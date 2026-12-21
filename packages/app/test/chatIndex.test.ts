// Review 97b: chat list writes are serialized; the sweep finds chats missing from the list.
import { describe, it, expect, vi } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', async () => {
  const { oneAtATime } = await import('../src/lib/keyQueue.ts');
  const tick = () => new Promise((r) => setTimeout(r, Math.random() * 3));
  const get = async (k: string) => { await tick(); return structuredClone(store.get(k)); };
  const put = async (k: string, v: unknown) => { await tick(); store.set(k, structuredClone(v)); };
  return {
    get, put,
    del: (k: string) => oneAtATime(`vault:${k}`, async () => { await tick(); store.delete(k); }),
    keys: async () => [...store.keys()],
    update: (k: string, change: (o: any) => any) => oneAtATime(`vault:${k}`, async () => { const o = await get(k); const n = change(o); if (n === undefined) return o; await put(k, n); return n; }),
  };
});
const chats = await import('../src/lib/chats.ts');

describe('chat list (review 97b)', () => {
  it('concurrent saves, pins and synced chats all stay on the list', async () => {
    store.clear();
    const mk = (i: number) => ({ ...chats.newChat('m'), id: 'c' + i, title: 'chat ' + i });
    await Promise.all([
      ...Array.from({ length: 20 }, (_, i) => chats.save(mk(i))),
      ...Array.from({ length: 10 }, (_, i) => chats.putSynced({ ...mk(100 + i), updatedAt: '2026-12-01T00:00:00Z' }, {})),
    ]);
    await Promise.all([chats.setPinned('c3', true), chats.save(mk(50)), chats.remove('c4'), chats.setFolder('c5', 'f')]);
    const ids = (await chats.index()).map((x) => x.id);
    expect(ids).toHaveLength(30);
    expect(ids).not.toContain('c4');
    expect((await chats.index()).find((x) => x.id === 'c3')?.pinned).toBe(true);
    expect((await chats.index()).find((x) => x.id === 'c5')?.folder).toBe('f');
  });
  it('the sweep deletes an expired chat missing from the list and puts a current one back', async () => {
    store.clear();
    const now = Date.now();
    const gone = { ...chats.newChat('m', '1h' as any), id: 'old', expiresAt: new Date(now - 1000).toISOString() };
    const keep = { ...chats.newChat('m'), id: 'keep', title: 'kept' };
    store.set('chat:old', gone); store.set('chat:keep', keep); store.set('chats', []);
    expect(await chats.sweep(now)).toBe(1);
    expect(store.has('chat:old')).toBe(false);
    expect((await chats.index()).map((x) => x.id)).toEqual(['keep']);
    store.set('chat:x', { id: 'x' }); await chats.removeAll();
    expect([...store.keys()].filter((k) => k.startsWith('chat:'))).toEqual([]);
  });
});

describe('answers written into the stored chat (U-midanswer)', () => {
  const q = { role: 'user', content: 'question', at: '2026-12-21T00:00:00Z' } as const;
  const a = { role: 'assistant', content: 'answer', at: '2026-12-21T00:00:01Z' } as const;
  const start = async (id: string) => { const c = { ...chats.newChat('m', null), id, messages: [q] }; await chats.save(c); return c; };
  it('keeps the title, timer and pin set while the model was answering', async () => {
    store.clear();
    await start('c1');
    await Promise.all([chats.setTimer('c1', '1h'), chats.rename('c1', 'my title'), chats.setPinned('c1', true)]);
    const s = await chats.saveAnswer('c1', [q, a], 'm2');
    expect(s).toMatchObject({ title: 'my title', ttl: '1h', model: 'm2' });
    expect(s!.expiresAt).toBe(chats.expiryOf(s!.createdAt, '1h'));
    expect((await chats.load('c1'))!.messages).toHaveLength(2);
    expect((await chats.index())[0]).toMatchObject({ title: 'my title', ttl: '1h', pinned: true, expiresAt: s!.expiresAt });
    const off = await chats.setTimer('c1', null);
    expect(off!.expiresAt).toBeUndefined();
    expect((await chats.index())[0].expiresAt).toBeUndefined();
  });
  it('never brings back a chat deleted during the answer, whatever the timing', async () => {
    store.clear();
    await start('gone'); await chats.remove('gone');
    expect(await chats.saveAnswer('gone', [q, a], 'm')).toBeUndefined();
    expect(await chats.setTimer('gone', '1h')).toBeUndefined();
    await chats.rename('gone', 'x');
    for (let i = 0; i < 40; i++) {
      await start('r' + i);
      await Promise.all(i % 2 ? [chats.saveAnswer('r' + i, [q, a], 'm'), chats.remove('r' + i)] : [chats.remove('r' + i), chats.saveAnswer('r' + i, [q, a], 'm')]);
    }
    expect([...store.keys()].filter((k) => k.startsWith('chat:'))).toEqual([]);
    expect(await chats.index()).toEqual([]);
  });
});
