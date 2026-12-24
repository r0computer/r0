// SA-syncreplay: a sync server replaying an old copy of a merged list (memory notes, personas, folders, address book)
// must not bring back an item deleted on this device, however many deletions came before it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', () => ({
  isUnlocked: () => true,
  get: async (k: string) => store.get(k),
  put: async (k: string, v: unknown) => { store.set(k, structuredClone(v)); },
  update: async (k: string, change: (o: any) => any) => { const n = change(store.get(k)); if (n !== undefined) store.set(k, structuredClone(n)); return n ?? store.get(k); },
  del: async (k: string) => { store.delete(k); },
  keys: async () => [...store.keys()],
}));
const { store: sync } = await import('../src/lib/sync.ts');
const memory = await import('../src/lib/memory.ts');

const rec = (name: string, data: unknown) => ({ name, data, updatedAt: '2026-12-24T00:00:00.000Z' } as any);
const ids = async () => (await memory.list()).map((m) => m.text);
/** What this device puts on the wire for its notes (the same function the sync round uses). */
const wire = async () => (await sync.snapshot()).find((x) => x.name === 'memories')!.data as { items: any[]; removed: string[] };

beforeEach(() => store.clear());

describe('a replayed old list cannot bring back a deleted note (SA-syncreplay)', () => {
  it('after many deletions, an old copy of the notes list replayed by the server leaves the deleted note deleted', async () => {
    // A note whose id sorts first, then 600 notes deleted in two rounds of "Delete all notes" (300 each).
    store.set('memories', [{ id: 'm-000000000001', text: 'I have diabetes', updatedAt: '2026-12-01T00:00:00.000Z' }]);
    const old = await wire(); // the server keeps this copy
    for (let round = 0; round < 2; round++) {
      store.set('memories', Array.from({ length: 300 }, (_, i) => ({ id: `m-${round}f${String(i).padStart(9, '0')}`, text: `note ${round} ${i}`, updatedAt: '2026-12-02T00:00:00.000Z' })));
      await memory.removeAll();
    }
    store.set('memories', [{ id: 'm-000000000001', text: 'I have diabetes', updatedAt: '2026-12-01T00:00:00.000Z' }]);
    await memory.remove('m-000000000001'); // the newest deletion
    expect(await ids()).toEqual([]);
    // another device's list arrives with one new note of its own: a normal merge that changes the list here
    const other = await wire();
    other.items.push({ id: 'm-ffffffffffff', text: 'Prefers short answers', updatedAt: '2026-12-24T00:00:00.000Z' });
    other.removed.push('m-fffffffffff0'); // and a deletion of its own
    expect(await sync.apply(rec('memories', other))).toBe('applied');
    // then the server replays the old copy
    await sync.apply(rec('memories', old));
    expect(await ids()).toEqual(['Prefers short answers']);
    expect((await wire()).removed).toContain('m-000000000001');
  });
});

describe('bounded deletions agree across devices (SA-syncreplay)', async () => {
  const { mergeLists } = await import('../src/lib/sync.ts');
  const { keepNewest, cleanWhen, TOMB_CAP } = await import('../src/lib/tombstones.ts');
  const valid = (x: any) => typeof x?.id === 'string';
  const time = (x: any) => x.at ?? '';
  const t = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString();

  it('keeps the newest deletions whatever their ids, and ids without a time last', () => {
    const ids = Array.from({ length: TOMB_CAP }, (_, i) => 'z' + String(i).padStart(5, '0'));
    const at = Object.fromEntries(ids.map((id, i) => [id, t(i)]));
    const k = keepNewest([...ids, 'a-newest', 'b-untimed'], { ...at, 'a-newest': t(5000) });
    expect(k.ids).toContain('a-newest');
    expect(k.ids).not.toContain('b-untimed');
    expect(k.ids).not.toContain('z00000'); // the oldest timed one goes
    expect(k.ids.length).toBe(TOMB_CAP);
  });

  it('two devices over the bound end with the same deletions and stop rewriting each other', () => {
    const mk = (pre: string, from: number) => { const ids = Array.from({ length: 700 }, (_, i) => `${pre}${i}`); return { ids, at: Object.fromEntries(ids.map((id, i) => [id, t(from + i)])) }; };
    const a = mk('a', 0), b = mk('b', 350);
    const wireOf = (x: { removed: string[]; removedAt: Record<string, string> }) => ({ items: [], removed: x.removed, removedAt: x.removedAt });
    const ma = mergeLists([], a.ids, wireOf({ removed: b.ids, removedAt: b.at }), valid, time, a.at)!;
    const mb = mergeLists([], b.ids, wireOf({ removed: a.ids, removedAt: a.at }), valid, time, b.at)!;
    expect(ma.removed).toEqual(mb.removed);
    expect(ma.removed.length).toBe(TOMB_CAP);
    expect(mergeLists([], ma.removed, wireOf(mb), valid, time, ma.removedAt)).toBeUndefined();
    expect(mergeLists([], mb.removed, wireOf(ma), valid, time, mb.removedAt)).toBeUndefined();
  });

  it('a list from an older app version (no times) still merges; far-future or malformed times are ignored', () => {
    const m = mergeLists([{ id: 'x', at: '1' }], [], { items: [], removed: ['x'] }, valid, time)!;
    expect(m.items).toEqual([]);
    expect(m.removed).toEqual(['x']);
    expect(cleanWhen({ a: '2099-01-01T00:00:00.000Z', b: 'soon', c: 7, d: t(1) })).toEqual({ d: t(1) });
    expect(cleanWhen(['x'])).toEqual({});
  });
});
