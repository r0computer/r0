// NIGHT-2af: approval + trade sent in one wallet prompt (EIP-5792), followed with wallet_getCallsStatus.
import { describe, expect, it } from 'vitest';
import { watchCalls } from '../src/lib/txWatch.ts';

const H = (c: string) => '0x' + c.repeat(64);
/** A wallet that answers wallet_getCallsStatus with the given answers in turn (the last one repeats); an Error throws. */
function wallet(answers: unknown[]) {
  let i = 0, asked = 0;
  const request = async (a: { method: string; params: unknown[] }) => {
    expect(a.method).toBe('wallet_getCallsStatus');
    asked++;
    const x = answers[Math.min(i++, answers.length - 1)];
    if (x instanceof Error) throw x;
    return x;
  };
  return { request, asked: () => asked };
}
const fast = { pollMs: 1, waitMs: 2000 };
const ok = (h: string) => ({ status: '0x1', transactionHash: h });
const bad = (h: string) => ({ status: '0x0', transactionHash: h });

describe('watchCalls', () => {
  it('waits through pending (100) and ends done on 200 with successful receipts', async () => {
    const w = wallet([{ status: 100 }, { status: 100 }, { status: 200, receipts: [ok(H('a')), ok(H('b'))] }]);
    expect(await watchCalls(w.request, 'id', fast)).toEqual({ state: 'done', hashes: [H('a'), H('b')] });
  });
  it('reads the older string statuses', async () => {
    const w = wallet([{ status: 'PENDING' }, { status: 'CONFIRMED', receipts: [ok(H('c'))] }]);
    expect((await watchCalls(w.request, 'id', fast)).state).toBe('done');
  });
  it('400 is "not sent", never "reverted onchain"', async () => {
    expect((await watchCalls(wallet([{ status: 400 }]).request, 'id', fast)).state).toBe('not-sent');
  });
  it('500 is reverted, 600 is partial, 200 with a failed receipt too', async () => {
    expect((await watchCalls(wallet([{ status: 500, receipts: [bad(H('d'))] }]).request, 'id', fast))).toEqual({ state: 'reverted', hashes: [H('d')] });
    expect((await watchCalls(wallet([{ status: 600 }]).request, 'id', fast)).state).toBe('partial');
    expect((await watchCalls(wallet([{ status: 200, receipts: [bad(H('e'))] }]).request, 'id', fast)).state).toBe('reverted');
    expect((await watchCalls(wallet([{ status: 200, receipts: [ok(H('e')), bad(H('f'))] }]).request, 'id', fast)).state).toBe('partial');
  });
  it('200 without receipts is not called a success unless the bought token arrived', async () => {
    const none = await watchCalls(wallet([{ status: 200, receipts: [] }]).request, 'id', { pollMs: 1, waitMs: 30 });
    expect(none.state).toBe('unseen');
    let n = 0;
    const seen = await watchCalls(wallet([{ status: 200 }]).request, 'id', { ...fast, landed: async () => ++n >= 2 });
    expect(seen.state).toBe('done');
  });
  it('a wallet that cannot report (method missing, id forgotten) is judged by what arrived', async () => {
    let reads = 0;
    const r = await watchCalls(wallet([new Error('Method not supported')]).request, 'id', { ...fast, landed: async () => ++reads >= 2 });
    expect(r).toEqual({ state: 'done', hashes: [] });
    expect(reads).toBe(2);
  });
  it('gives up as unseen after the wait, saying whether the wallet ever reported the batch', async () => {
    expect(await watchCalls(wallet([{ status: 100 }]).request, 'id', { pollMs: 1, waitMs: 20 })).toEqual({ state: 'unseen', hashes: [], told: true });
    expect(await watchCalls(wallet([null]).request, 'id', { pollMs: 1, waitMs: 20, landed: async () => false })).toEqual({ state: 'unseen', hashes: [], told: false });
  });
  it('stops asking the wallet once the card is closed, and says it is slow once', async () => {
    const w = wallet([{ status: 100 }]);
    let open = true, slow = 0;
    setTimeout(() => { open = false; }, 40);
    const r = await watchCalls(w.request, 'id', { pollMs: 5, waitMs: 60_000, slowMs: 10, onSlow: () => slow++, open: () => open });
    expect(r.state).toBe('unseen');
    expect(slow).toBe(1);
    const asked = w.asked();
    await new Promise((ok) => setTimeout(ok, 30));
    expect(w.asked()).toBe(asked);
  });
});
