import { describe, it, expect } from 'vitest';
import { cleanChat, cleanIndexItem } from '../src/lib/chatSchema.ts';
import { messageRows } from '../src/lib/messagePanel.ts';

const now = Date.parse('2026-12-20T12:00:00Z');
const at = '2026-12-20T10:00:00Z';
const verify = { state: 'verified', summary: 'ok', provider: 'p', verifiedAt: at, checks: [{ id: 'quote', status: 'pass' }] };
const chat = (x: any = {}) => ({ id: 'ab12', title: 't', model: 'm', createdAt: at, updatedAt: at, ttl: null, messages: [
  { role: 'user', content: 'hi', at }, { role: 'assistant', content: 'yo', at, model: 'm', verify }], ...x });

describe('strict chat reader (review 97e)', () => {
  it('accepts a normal chat unchanged', () => {
    expect(cleanChat(chat(), now)).toEqual(chat());
  });
  it('refuses wrong types, bad ids, future dates and disappearing chats without a valid end', () => {
    for (const bad of [null, 'x', chat({ id: 'XYZ' }), chat({ id: 7 }), chat({ updatedAt: 'soon' }), chat({ updatedAt: '2027-06-01T00:00:00Z' }),
      chat({ messages: 'no' }), chat({ messages: [{ role: 'system', content: 'x', at }] }), chat({ messages: [{ role: 'user', content: 5, at }] }),
      chat({ messages: [{ role: 'user', content: 'x', at: '2099-01-01T00:00:00Z' }] }),
      chat({ ttl: '1h' }), chat({ ttl: '1h', expiresAt: 'never' }), chat({ ttl: '5y', expiresAt: at }), chat({ expiresAt: at })]) {
      expect(cleanChat(bad, now)).toBeUndefined();
    }
    expect(cleanChat(chat({ updatedAt: '2026-12-21T06:00:00Z' }), now)).toBeDefined(); // a few hours of clock skew is fine
    expect(cleanChat(chat({ ttl: '1h', expiresAt: '2026-12-20T13:00:00Z' }), now)?.expiresAt).toBe('2026-12-20T13:00:00Z');
  });
  it('drops optional fields of the wrong type instead of storing them', () => {
    const c = cleanChat(chat({ title: { x: 1 }, cacheSecret: 'short', persona: { id: 1 }, messages: [
      { role: 'assistant', content: 'a', at, model: 5, doc: { name: 'd' }, relay: { requestBytes: 'big' }, verify: { state: 'verified' }, receipt: 'r', stopped: 'yes',
        alt: { role: 'assistant', content: 'b', at, alt: { role: 'assistant', content: 'c', at } } }] }), now)!;
    expect(c.title).toBe('Chat');
    expect(c).not.toHaveProperty('cacheSecret');
    expect(c).not.toHaveProperty('persona');
    expect(c.messages[0]).toEqual({ role: 'assistant', content: 'a', at, alt: { role: 'assistant', content: 'b', at } });
    const v = cleanChat(chat({ messages: [{ role: 'assistant', content: 'a', at, verify: { ...verify, checks: [{ id: 'q', status: 'great' }, { id: 'r', status: 'pass' }] } }] }), now)!;
    expect(v.messages[0].verify!.checks).toEqual([{ id: 'r', status: 'pass' }]);
  });
  it('marks answers from a file, and the panel says whose checks they are', () => {
    const c = cleanChat(chat(), now, { kind: 'export', at: '2026-12-20T11:00:00Z' })!;
    expect(c.messages[0].restored).toBeUndefined(); // a question has no checks
    expect(c.messages[1].restored).toEqual({ kind: 'export', at: '2026-12-20T11:00:00Z' });
    const row = messageRows(c.messages[1]).find((r) => r.id === 'restored')!;
    expect(row.sentence).toMatch(/a readable export restored on 2026-12-20\. The checks shown here were run by the browser that made the file, not by this one/);
    // an older mark is kept when the chat is backed up and restored again
    expect(cleanChat(c, now, { kind: 'backup', at: '2026-12-20T11:30:00Z' })!.messages[1].restored!.kind).toBe('export');
  });
  it('index entries keep only typed fields', () => {
    expect(cleanIndexItem({ id: 'ab', updatedAt: at, ttl: 'x', pinned: 'yes', folder: 3 }, now)).toEqual({ id: 'ab', title: 'Chat', updatedAt: at, ttl: null });
    expect(cleanIndexItem({ id: 'ab', updatedAt: '3000-01-01T00:00:00Z' }, now)).toBeUndefined();
  });
});
