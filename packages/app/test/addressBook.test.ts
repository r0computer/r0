// W5: address book in the vault, merged by encrypted sync.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => structuredClone(store.get(k)),
  put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
  update: async (k: string, change: (o: any) => any) => { const n = change(structuredClone(store.get(k))); if (n !== undefined) store.set(k, structuredClone(n)); return n ?? store.get(k); },
  isUnlocked: () => true,
  keys: async () => [...store.keys()],
  del: async (k: string) => { store.delete(k); },
}));
const book = await import('../src/lib/addressBook.ts');
const { mergeLists } = await import('../src/lib/sync.ts');

const V = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';

describe('W5 address book', () => {
  beforeEach(() => store.clear());

  it('saves checksummed, one entry per address, edits and deletes', async () => {
    const a = await book.save({ address: V.toLowerCase(), label: '  Cold   wallet ', note: ' hardware, in the safe ' });
    expect(a).toMatchObject({ address: V, label: 'Cold wallet', note: 'hardware, in the safe' });
    const b = await book.save({ address: V, label: 'Cold' }); // same address: updates
    expect(b.id).toBe(a.id);
    expect(b.note).toBeUndefined();
    expect(await book.list()).toHaveLength(1);
    expect(await book.labels()).toEqual({ [V.toLowerCase()]: 'Cold' });
    await book.remove(a.id);
    expect(await book.list()).toEqual([]);
    expect(await book.removedIds()).toEqual([a.id]);
  });

  it('refuses bad input with plain sentences', async () => {
    await expect(book.save({ address: '0x12', label: 'x' })).rejects.toThrow(/40 hexadecimal/);
    await expect(book.save({ address: V.replace('d8dA', 'd8DA'), label: 'x' })).rejects.toThrow(/checksum/);
    await expect(book.save({ address: V, label: '   ' })).rejects.toThrow(/label/);
    await expect(book.save({ address: V, label: 'x', note: 'n'.repeat(1001) })).rejects.toThrow(/under 1000/);
  });

  it('editing an entry to an address another entry has keeps one and passes the removal to sync', async () => {
    const a = await book.save({ address: V, label: 'A' });
    const b = await book.save({ address: '0x' + '11'.repeat(20), label: 'B' });
    await book.save({ id: b.id, address: V, label: 'B now' });
    expect((await book.list()).map((x) => [x.id, x.label])).toEqual([[b.id, 'B now']]);
    expect(await book.removedIds()).toEqual([a.id]);
  });

  it('sync merge: union by id, newer edit wins, deletions travel, malformed entries are dropped', async () => {
    const mine = [{ id: 'a1', address: V, label: 'Mine', updatedAt: '2026-12-20T01:00:00Z' }];
    const remote = { items: [
      { id: 'a1', address: V, label: 'Renamed', updatedAt: '2026-12-20T02:00:00Z' },
      { id: 'a2', address: '0x' + '22'.repeat(20), label: 'Other', note: 'n', updatedAt: '2026-12-20T01:00:00Z' },
      { id: 'a3', address: 'not an address', label: 'Bad', updatedAt: '2026-12-20T01:00:00Z' },
      { id: 'a4', address: '0x' + '33'.repeat(20), label: 'x'.repeat(61), updatedAt: '2026-12-20T01:00:00Z' },
      { id: 'a5', address: '0x' + '44'.repeat(20), label: 'Gone', updatedAt: '2026-12-20T01:00:00Z' },
    ], removed: ['a5'] };
    const m = mergeLists(mine, [], remote, book.valid, (x: any) => x.updatedAt)!;
    expect(m.items.map((x: any) => [x.id, x.label])).toEqual([['a1', 'Renamed'], ['a2', 'Other']]);
    expect(m.removed).toEqual(['a5']);
  });

  it('the sync store sends the book and applies a remote one', async () => {
    const { store: syncStore } = await import('../src/lib/sync.ts');
    await book.save({ address: V, label: 'Here' });
    const snap = await syncStore.snapshot();
    const rec = snap.find((x) => x.name === 'addressbook') as any;
    expect(rec.data.items.map((x: any) => x.label)).toEqual(['Here']);
    const other = { id: 'zz', address: '0x' + '55'.repeat(20), label: 'There', updatedAt: '2026-12-20T03:00:00Z' };
    expect(await syncStore.apply({ name: 'addressbook', updatedAt: '', data: { items: [...rec.data.items, other], removed: [] } } as any)).toBe('applied');
    expect((await book.list()).map((x) => x.label)).toEqual(['Here', 'There']);
    expect(await syncStore.apply({ name: 'addressbook', updatedAt: '', data: { items: [...rec.data.items, other], removed: [] } } as any)).toBe('same');
  });
});

describe('W5 address book in encrypted backups', () => {
  it('backs up the book and restores only addresses this device lacks', async () => {
    const backup = await import('../src/lib/backup.ts');
    const mine = { id: 'a1', address: V, label: 'Mine', updatedAt: 't' };
    const theirs = { id: 'b1', address: V, label: 'Backup label', updatedAt: 't' };
    const fresh = { id: 'b2', address: '0x' + '66'.repeat(20), label: 'New', note: 'n', updatedAt: 't' };
    const data = backup.pick({ index: [], chats: [], folders: [], personas: [], addresses: [theirs, fresh] }, false);
    expect(data.addresses).toHaveLength(2);
    const m = backup.merge({ index: [], folders: [], personas: [], addresses: [mine] }, { ...data, addresses: [theirs, fresh, { id: 'x', address: 'bad', label: 'x', updatedAt: 't' } as any].filter(book.valid) }, 'k');
    expect(m.addresses!.map((e) => e.label)).toEqual(['Mine', 'New']);
    expect(backup.describe(m.report)).toContain('1 address');
  });
});
