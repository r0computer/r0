import { describe, it, expect, vi } from 'vitest';

const store = new Map<string, unknown>();
const tick = () => new Promise((r) => setTimeout(r, 1));
vi.mock('../src/lib/vault.ts', () => ({
  // slow async storage, so unserialized read-modify-write would interleave
  get: async (k: string) => { await tick(); return structuredClone(store.get(k)); },
  put: async (k: string, v: unknown) => { await tick(); store.set(k, structuredClone(v)); },
}));
const { useAlt, compareOptions, compareTarget, forRegenerate } = await import('../src/lib/turns.ts');
const { toWire } = await import('../src/lib/send.ts');
const credits = await import('../src/lib/credits.ts');
import type { Chat, Msg } from '../src/lib/chats.ts';

const at = '2026-12-19T10:00:00Z';
const u = (content: string): Msg => ({ role: 'user', content, at });
const a = (content: string, model: string, extra: Partial<Msg> = {}): Msg => ({ role: 'assistant', content, at, model, ...extra });
const chat = (messages: Msg[]): Chat => ({ id: 'x', title: 't', model: 'm1', createdAt: at, updatedAt: at, ttl: null, messages });

describe('compare mode', () => {
  const c = chat([u('q'), { ...a('from m1', 'm1'), alt: a('from m2', 'm2') }]);
  it('U-dropped: what is on screen of an answer that broke off is sent with the next question; an empty failure is not', () => {
    const m = (o: any) => ({ at: '', ...o });
    const w = (content: string) => toWire({ id: 'x', messages: [m({ role: 'user', content: 'q' }), m({ role: 'assistant', content, error: 'lost' }), m({ role: 'user', content: 'go on' })] } as any).map((x) => x.content);
    expect(w('half an ans')).toEqual(['q', 'half an ans', 'go on']);
    expect(w('')).toEqual(['q', 'go on']);
  });
  it('sends only the main answer back to the model', () => {
    expect(toWire(c)).toEqual([{ role: 'user', content: 'q' }, { role: 'assistant', content: 'from m1' }]);
  });
  it('swaps which answer follow-ups use', () => {
    const s = useAlt(c, 1);
    expect(s.messages[1].content).toBe('from m2');
    expect(s.messages[1].alt?.content).toBe('from m1');
    expect(s.messages[1].alt?.alt).toBeUndefined();
    expect(toWire(s)[1].content).toBe('from m2');
    expect(useAlt(s, 1).messages[1].content).toBe('from m1');
    expect(c.messages[1].content).toBe('from m1'); // original untouched
    expect(useAlt(c, 0)).toBe(c); // nothing to swap
  });
  it('regenerate drops both answers', () => {
    expect(forRegenerate(c)!.messages).toEqual([u('q')]);
  });
  it('offers only other verified models and keeps a valid choice', () => {
    const models = [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }, { id: 'bad' }];
    const opts = compareOptions(models, (id) => id !== 'bad', 'm1');
    expect(opts.map((m) => m.id)).toEqual(['m2', 'm3']);
    expect(compareTarget(opts, 'm3')).toBe('m3');
    expect(compareTarget(opts, 'm1')).toBe('m2'); // the current model cannot be its own comparison
    expect(compareTarget(opts, 'gone')).toBe('m2');
    expect(compareTarget([], 'm2')).toBeUndefined();
  });
});

describe('credits under concurrency', () => {
  it('two answers at once never take the same token', async () => {
    const cfg = { issuerKey: 'k' } as any;
    store.set('credits', { issuerKey: 'k', tokens: ['t1', 't2', 't3', 't4', 't5'] });
    const [x, y] = await Promise.all([credits.take(cfg, 2), credits.take(cfg, 2)]);
    expect(new Set([...x, ...y]).size).toBe(4);
    expect(await credits.balance(cfg)).toBe(1);
  });
  it('a failed take does not block the next one, and refunds are not lost', async () => {
    const cfg = { issuerKey: 'k' } as any;
    store.set('credits', { issuerKey: 'k', tokens: ['t1'] });
    const r = await Promise.allSettled([credits.take(cfg, 5), credits.giveBack(cfg, ['t9']), credits.take(cfg, 1)]);
    expect(r.map((x) => x.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
    expect(await credits.balance(cfg)).toBe(1);
  });
});
