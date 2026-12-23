// U-evgone: deleting a chat (by hand, by its timer, through sync, or all at once) also deletes the stored attestation
// evidence that only it pointed at; evidence another chat still points at, or that an answer being written may need,
// stays.
import { describe, it, expect, vi } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', async () => {
  const { oneAtATime } = await import('../src/lib/keyQueue.ts');
  const get = async (k: string) => structuredClone(store.get(k));
  const put = async (k: string, v: unknown) => { store.set(k, structuredClone(v)); };
  return {
    get, put, isUnlocked: () => true,
    del: async (k: string) => { store.delete(k); },
    keys: async () => [...store.keys()],
    update: (k: string, change: (o: any) => any) => oneAtATime(`vault:${k}`, async () => { const o = await get(k); const n = change(o); if (n === undefined) return o; await put(k, n); return n; }),
  };
});
const chats = await import('../src/lib/chats.ts');
const ev = await import('../src/lib/evidence.ts');

const nonce = (c: string) => c.repeat(64);
const evid = (n: string) => ({ nonce: n, capturedAt: '2026-12-23T00:00:00Z' }) as any;
const answer = (n: string) => ({ role: 'assistant', content: 'a', verify: { nonce: n } }) as any;
const kept = () => [...store.keys()].filter((k) => k.startsWith('ev:')).map((k) => k.slice(3, 4)).sort().join('');

async function setup() {
  store.clear();
  // Saved directly into the store: evidence saved through saveEvidence counts as in use for 10 minutes.
  store.set('evidence-index', ['a', 'b', 'c', 'd'].map((x) => ({ nonce: nonce(x), at: '2026-12-23T00:00:00Z' })));
  for (const x of ['a', 'b', 'c', 'd']) store.set('ev:' + nonce(x), evid(nonce(x)));
  const t = '2026-12-23T00:00:00Z';
  await chats.save({ ...chats.newChat('m'), id: 'one', messages: [answer(nonce('a')), answer(nonce('b'))] });
  await chats.save({ ...chats.newChat('m'), id: 'two', messages: [answer(nonce('b')), answer(nonce('c'))] });
  await chats.save({ ...chats.newChat('m', '1h'), id: 'gone', createdAt: t, updatedAt: t, messages: [answer(nonce('d'))] });
}

describe('evidence of deleted chats (U-evgone)', () => {
  it('a deleted chat takes the evidence only it pointed at', async () => {
    await setup();
    await chats.remove('one');
    expect(kept()).toBe('bcd'); // b is still used by chat two
    expect((store.get('evidence-index') as any[]).map((x) => x.nonce[0]).join('')).toBe('bcd');
    await chats.remove('two');
    expect(kept()).toBe('d');
  });
  it('an expired disappearing chat takes its evidence', async () => {
    await setup();
    expect(await chats.sweep(Date.parse('2026-12-24T00:00:00Z'))).toBe(1);
    expect(kept()).toBe('abc');
  });
  it('evidence saved in this tab in the last 10 minutes stays (an answer may not be stored yet)', async () => {
    await setup();
    await ev.saveEvidence(evid(nonce('a'))); // already kept: counts as used again
    await chats.remove('one');
    expect(kept()).toBe('abcd');
    expect(await ev.forgetEvidence([nonce('a')], Date.now() + 11 * 60_000)).toBe(1);
    expect(kept()).toBe('bcd');
  });
  it('Delete all chats takes all evidence', async () => {
    await setup();
    await chats.removeAll();
    expect(kept()).toBe('');
    expect(store.get('evidence-index')).toEqual([]);
  });
});
