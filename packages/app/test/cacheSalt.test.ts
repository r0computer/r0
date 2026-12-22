import { DATE_RE } from '../../attest/src/dateLine.ts';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { toWire, withoutTag, saltFor } from '../src/lib/send.ts';
import { identityLine } from '../../attest/src/identityLine.ts';
import { saltTag, saltLine, SALT_RE, cacheSaltOn, setCacheSaltOn } from '../src/lib/cacheSalt.ts';
import type { Chat } from '../src/lib/chats.ts';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });

const doc = { name: 'a.txt', text: 'DOC' };
const chat = (extra: Partial<Chat> = {}): Chat => ({ id: 'c1', title: 't', model: 'm', createdAt: '', updatedAt: '', ttl: null, messages: [{ role: 'user', content: 'q' } as any], cacheSecret: 'ab'.repeat(32), saltSecret: 'cd'.repeat(32), ...extra });

describe('per-chat prompt-cache salt (items 147, 149)', () => {
  beforeEach(() => store.clear());
  it('comes from the chat\'s own salt secret, not from the secret sealed providers receive', () => {
    const t = saltFor(chat());
    expect(t).toBe(saltTag('cd'.repeat(32)));
    expect(t).toMatch(/^[0-9a-f]{24}$/);
    expect(saltFor(chat({ cacheSecret: 'ef'.repeat(32) }))).toBe(t);
    expect(saltFor(chat({ saltSecret: 'ef'.repeat(32) }))).not.toBe(t);
    expect(saltFor(chat({ saltSecret: undefined }))).not.toBe(saltFor(chat({ id: 'c2', saltSecret: undefined })));
  });
  it('U-identity-c: the model name line after the date, before the persona', () => {
    const now = new Date(2026, 11, 1, 23, 59), D = 'Today is Tuesday, 1 December 2026.', I = identityLine({ name: 'Qwen 3.8', weights: 'Qwen/Qwen3.8-27B', provider: 'NEAR AI' });
    const c = { id: 'x', messages: [{ role: 'user', content: 'q', at: '' }], persona: { prompt: 'Be brief.' } } as any;
    expect(toWire(c, undefined, false, undefined, now, I)[0]).toEqual({ role: 'system', content: `${D}\n\n${I}\n\nBe brief.` });
    expect(toWire(c, undefined, false, undefined, now)[0].content).not.toContain('You are');
  });
  it('U-date: the day of this device after the tag, in one leading system message, kept in the receipt view', () => {
    const now = new Date(2026, 11, 1, 23, 59), D = 'Today is Tuesday, 1 December 2026.', t = 'a'.repeat(24);
    const c = (o: any = {}) => ({ id: 'x', messages: [{ role: 'user', content: 'q', at: '' }], ...o }) as any;
    expect(toWire(c(), undefined, false, undefined, now)).toEqual([{ role: 'system', content: D }, { role: 'user', content: 'q' }]);
    const w = toWire(c({ persona: { prompt: 'Be brief.' } }), t, false, undefined, now);
    expect(w).toEqual([{ role: 'system', content: `${saltLine(t)}\n\n${D}\n\nBe brief.` }, { role: 'user', content: 'q' }]);
    expect(withoutTag(w)[0].content).toBe(`${D}\n\nBe brief.`);
    expect(withoutTag(toWire(c(), t, false, undefined, now))[0]).toEqual({ role: 'system', content: D });
    expect(D).toMatch(DATE_RE);
  });
  it('starts the very first message, merged with the persona; a document stays in the question', () => {
    const t = 'a'.repeat(24), L = saltLine(t);
    expect(toWire(chat(), t)).toEqual([{ role: 'system', content: L }, { role: 'user', content: 'q' }]);
    expect(toWire(chat({ persona: { prompt: 'Be brief.' } as any }), t)).toEqual([{ role: 'system', content: `${L}\n\nBe brief.` }, { role: 'user', content: 'q' }]);
    const d = toWire(chat({ messages: [{ role: 'user', content: 'q', doc } as any] }), t);
    expect(d.length).toBe(2);
    expect(d[0].content).toBe(L); expect(d[1].content).toMatch(/^The user attached a document[\s\S]*<document/);
    const pd = toWire(chat({ persona: { prompt: 'Be brief.' } as any, messages: [{ role: 'user', content: 'q', doc } as any] }), t);
    expect(pd.map((m) => m.role)).toEqual(['system', 'user']);
    expect(pd[0].content).toBe(`${L}\n\nBe brief.`);
    expect(toWire(chat({ persona: { prompt: 'P' } as any, messages: [{ role: 'user', content: 'q', doc } as any] })).map((m) => m.role)).toEqual(['system', 'user']);
  });
  it('receipts record the conversation without the tag', () => {
    const t = 'b'.repeat(24);
    for (const c of [chat(), chat({ persona: { prompt: 'P' } as any }), chat({ messages: [{ role: 'user', content: 'q', doc } as any] })]) {
      expect(JSON.stringify(withoutTag(toWire(c, t)))).not.toContain(t);
      expect(withoutTag(toWire(c))).toEqual(toWire(c));
    }
    expect(withoutTag(toWire(chat(), t))).toEqual([{ role: 'user', content: 'q' }]);
    expect(withoutTag(toWire(chat({ persona: { prompt: 'P' } as any }), t))).toEqual([{ role: 'system', content: 'P' }, { role: 'user', content: 'q' }]);
    expect(SALT_RE.exec(saltLine(t))?.[1]).toBe(t);
  });
  it('is on by default and can be turned off', () => {
    expect(cacheSaltOn()).toBe(true);
    setCacheSaltOn(false); expect(cacheSaltOn()).toBe(false); expect(store.get('r0-cache-salt')).toBe('0');
    setCacheSaltOn(true); expect(cacheSaltOn()).toBe(true);
  });
  it('U-tworow: questions without an answer between them reach the model as one message', () => {
    const u = (content: string, more = {}) => ({ role: 'user', content, ...more }) as any, a = (content: string, more = {}) => ({ role: 'assistant', content, ...more }) as any;
    const w = (messages: any[], images = false) => toWire(chat({ messages }), undefined, images);
    expect(w([u('one'), a('', { error: 'no' }), u('two', { doc }), a('', { stopped: true }), u('three'), a('ok'), u('four')]).map((m) => [m.role, m.content])).toEqual([
      ['user', expect.stringMatching(/^one\n\nThe user attached a document[^]*DOC[^]*two\n\nthree$/)], ['assistant', 'ok'], ['user', 'four']]);
    expect(w([u('q'), a('half', { error: 'broke off' }), u('go on')]).map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    const pic = { name: 'p.png', type: 'image/png', data: 'AAAA', size: 3 };
    const m = w([u('look', { image: pic }), a('', { error: 'no' }), u('and now?')], true);
    expect(m).toHaveLength(1);
    expect((m[0].content as any[]).map((p) => p.type)).toEqual(['text', 'image_url', 'text']);
  });
});
