// U-share-proof-b: kept enclave replies: only bytes that hash to the receipt, round trip, 7 days, count and size
// limits, and gone with the chat that holds the answer (or with everything).
import { describe, it, expect, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, enc } from '../../attest/src/bytes.ts';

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
const r = await import('../src/lib/replies.ts');
const chats = await import('../src/lib/chats.ts');

const key = { v: 4 as const, rk: 'a'.repeat(64), clientPub: 'b'.repeat(64), requestNonce: 'c'.repeat(32), path: '/v1/chat/completions', stream: true };
const rh = (c: string) => '0x' + c.repeat(64);
const bytes = (t: string) => enc.encode(`data: ${t}\n\n`);
const hashOf = (b: Uint8Array) => bytesToHex(sha256(b));
const kept = () => [...store.keys()].filter((k) => k.startsWith('reply:')).length;
const DAY = 86_400_000, T0 = Date.parse('2026-12-23T00:00:00Z');

describe('kept enclave replies', () => {
  it('keeps only bytes that hash to the receipt, and gives them back exactly', async () => {
    store.clear();
    const b = bytes('x'.repeat(5000));
    expect(await r.saveReply(rh('1'), hashOf(b), b, key, T0)).toBe(true);
    expect(await r.saveReply(rh('2'), hashOf(bytes('other')), b, key, T0)).toBe(false);
    expect(await r.saveReply('nothex', hashOf(b), b, key, T0)).toBe(false);
    const back = await r.loadReply(rh('1'), T0 + 1000);
    expect(back && hashOf(back.stream)).toBe(hashOf(b));
    expect(back?.key).toEqual(key);
    expect(await r.hasReply(rh('1'), T0)).toBe(true);
    expect(await r.hasReply(rh('2'), T0)).toBe(false);
    // stored compressed
    expect(((store.get('reply:' + rh('1')) as any).z as string).length).toBeLessThan(500);
  });
  it('is gone after 7 days, and the oldest go first beyond the count limit', async () => {
    store.clear();
    const b = bytes('one');
    await r.saveReply(rh('1'), hashOf(b), b, key, T0);
    expect(await r.loadReply(rh('1'), T0 + 8 * DAY)).toBeUndefined();
    expect(await r.hasReply(rh('1'), T0 + 8 * DAY)).toBe(false);
    const b2 = bytes('two');
    await r.saveReply(rh('2'), hashOf(b2), b2, key, T0 + 8 * DAY);
    expect(store.has('reply:' + rh('1'))).toBe(false);
    expect(kept()).toBe(1);
    store.clear();
    for (let i = 0; i < r.MAX_REPLIES + 5; i++) { const x = bytes(String(i)); await r.saveReply('0x' + i.toString(16).padStart(64, '0'), hashOf(x), x, key, T0 + i); }
    expect(kept()).toBe(r.MAX_REPLIES);
    expect(store.has('reply:0x' + '0'.repeat(64))).toBe(false);
  });
  it('goes with the chat that holds the answer, or with all chats', async () => {
    store.clear();
    const b = bytes('a');
    for (const c of ['1', '2', '3']) await r.saveReply(rh(c), hashOf(b), b, key, Date.now());
    const msg = (h: string, alt?: string) => ({ role: 'assistant', content: 'a', at: '', receipt: { receiptHash: h }, ...(alt ? { alt: { role: 'assistant', content: 'b', at: '', receipt: { receiptHash: alt } } } : {}) }) as any;
    await chats.save({ ...chats.newChat('m'), id: 'one', messages: [msg(rh('1'), rh('2'))] });
    await chats.save({ ...chats.newChat('m'), id: 'two', messages: [msg(rh('3'))] });
    await chats.remove('one');
    expect(await r.hasReply(rh('1'))).toBe(false);
    expect(await r.hasReply(rh('2'))).toBe(false);
    expect(await r.hasReply(rh('3'))).toBe(true);
    await chats.removeAll();
    expect(kept()).toBe(0);
  });
});
