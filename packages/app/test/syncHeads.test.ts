import { describe, it, expect, vi } from 'vitest';
const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', () => ({
  isUnlocked: () => true,
  get: async (k: string) => store.get(k),
  put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
  update: async (k: string, change: (o: any) => any) => { const n = change(store.get(k)); if (n !== undefined) store.set(k, structuredClone(n)); return n ?? store.get(k); },
  keys: async () => [...store.keys()],
}));
const { store: sync } = await import('../src/lib/sync.ts');
const { others } = await import('../src/lib/deviceHeads.ts');

const code = (at: string) => 'r0head1:3:' + 'ab'.repeat(32) + ':' + at + ':0x' + '11'.repeat(65);
const head = (id: string, at: string) => ({ id, at, code: code(at) });
const rec = (name: string, data: unknown) => ({ name, data, updatedAt: '' } as any);

describe('per-device key log head records (review 97d)', () => {
  it('keeps the newest head per device, ignores replays, mismatched names and bad data', async () => {
    const a = 'aaaa1111bbbb2222';
    expect(await sync.apply(rec('keylog-head:' + a, head(a, '2026-12-19T10:00:00Z')))).toBe('applied');
    expect(await sync.apply(rec('keylog-head:' + a, head(a, '2026-12-18T10:00:00Z')))).toBe('same'); // an older copy replayed
    expect(await sync.apply(rec('keylog-head:' + a, head(a, '2026-12-19T10:00:00Z')))).toBe('same');
    expect(await sync.apply(rec('keylog-head:cccc3333dddd4444', head(a, '2026-12-20T10:00:00Z')))).toBe('same'); // name does not match
    expect(await sync.apply(rec('keylog-head:' + a, { id: a, at: 'x', code: 'nope' }))).toBe('same');
    expect(await sync.apply(rec('keylog-head:' + a, head(a, '2026-12-20T09:00:00Z')))).toBe('applied');
    expect(await others()).toEqual([head(a, '2026-12-20T09:00:00Z')]);
    // the older shared list cannot take a newer head away
    expect(await sync.apply(rec('keylog-heads', { items: [head(a, '2026-12-01T00:00:00Z')], removed: [] }))).toBe('same');
    expect((await others())[0].at).toBe('2026-12-20T09:00:00Z');
  });
});

describe('synced chats are read strictly (review 97e)', () => {
  const at = new Date(Date.now() - 3600_000).toISOString();
  const good = { id: 'abcd', title: 't', model: 'm', createdAt: at, updatedAt: at, ttl: null, messages: [{ role: 'user', content: 'hi', at }] };
  it('refuses malformed, disappearing or far-future chats; applies a good one', async () => {
    const far = '2099-01-01T00:00:00.000Z';
    for (const [d, u] of [[{ chat: { ...good, messages: [{ role: 'x', content: 'hi', at }] } }, at], [{ chat: { ...good, ttl: '1h', expiresAt: at } }, at],
      [{ chat: { ...good, updatedAt: far } }, far], [{ chat: good }, far], [{ chat: { ...good, id: 'ffff' } }, at], [null, at]] as const) {
      expect(await sync.apply({ name: 'chat:abcd', data: d, updatedAt: u } as any)).toBe('rejected');
    }
    expect(await sync.apply({ name: 'chat:abcd', data: { chat: good, pinned: 'yes', folder: 5 }, updatedAt: at } as any)).toBe('applied');
    const { index } = await import('../src/lib/chats.ts');
    const i = (await index()).find((x) => x.id === 'abcd')!;
    expect(i.pinned).toBeFalsy();
    expect(i.folder).toBeUndefined();
  });
});
