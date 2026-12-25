// NIGHT-2e: a transaction the wallet sped up or cancelled gets a new hash; the watcher notices that the nonce was used
// while the known hash has no receipt, and the cards judge the step by its effect.
import { describe, it, expect } from 'vitest';
import { watchTx, approveArgs, approvalLanded, readAllowanceOf, type TxRead } from '../src/lib/txWatch.ts';

const ME = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', H = '0x' + '12'.repeat(32), TOKEN = '0x' + 'aa'.repeat(20), SPENDER = '0x' + 'bb'.repeat(20);
const hex = (n: bigint | number) => '0x' + n.toString(16);

/** A node script: per poll (receipt status or null, tx nonce or null, account nonce). */
function chain(o: { receipt?: (i: number) => string | null; tx?: (i: number) => number | null; count?: (i: number) => number; allowance?: (i: number) => bigint | undefined }) {
  let polls = 0, allowReads = 0;
  const asked: string[][] = [];
  const read: TxRead = async (calls) => {
    asked.push(calls.map((c) => c.method));
    const i = calls[0].method === 'eth_getTransactionReceipt' ? polls++ : polls;
    return calls.map((c) => {
      if (c.method === 'eth_getTransactionReceipt') { const s = o.receipt?.(i) ?? null; return { result: s === null ? null : { status: s } }; }
      if (c.method === 'eth_getTransactionByHash') { const n = o.tx?.(i) ?? null; return n === null ? { error: 'no such transaction' } : { result: { nonce: hex(n), from: ME } }; }
      if (c.method === 'eth_getTransactionCount') return { result: hex(o.count?.(i) ?? 0) };
      if (c.method === 'eth_call') { const v = o.allowance?.(allowReads++); return v === undefined ? { error: 'x' } : { result: '0x' + v.toString(16).padStart(64, '0') }; }
      return { error: 'unexpected' };
    });
  };
  return { read, asked, polls: () => polls };
}

describe('watchTx', () => {
  it('a receipt decides at once', async () => {
    expect(await watchTx(chain({ receipt: () => '0x1' }).read, H, ME, { pollMs: 1 })).toEqual({ state: 'done', hash: H });
    expect(await watchTx(chain({ receipt: () => '0x0' }).read, H, ME, { pollMs: 1 })).toEqual({ state: 'reverted', hash: H });
  });
  it('the nonce used three times in a row without a receipt is a replaced transaction', async () => {
    const c = chain({ tx: () => 7, count: (i) => (i >= 2 ? 8 : 7) });
    const w = await watchTx(c.read, H, ME, { pollMs: 1 });
    expect(w).toEqual({ state: 'replaced', hash: H });
    // poll 0 learns the nonce, polls 1 sees it unused, 2-4 see it used
    expect(c.polls()).toBe(5);
    expect(c.asked[0]).toEqual(['eth_getTransactionReceipt', 'eth_getTransactionByHash']);
    expect(c.asked[1]).toEqual(['eth_getTransactionReceipt', 'eth_getTransactionCount']);
  });
  it('a node that is a block behind (nonce used, then not) does not count as replaced; a late receipt wins', async () => {
    const lag = chain({ tx: () => 7, count: (i) => [7, 7, 8, 8, 7, 8][i] ?? 8, receipt: (i) => (i >= 6 ? '0x1' : null) });
    expect((await watchTx(lag.read, H, ME, { pollMs: 1 })).state).toBe('done');
  });
  it('no answer in time: says whether the network knew the transaction', async () => {
    expect(await watchTx(chain({ tx: () => 3, count: () => 3 }).read, H, ME, { pollMs: 1, waitMs: 15 })).toEqual({ state: 'unseen', hash: H, known: true });
    expect(await watchTx(chain({}).read, H, ME, { pollMs: 1, waitMs: 15 })).toEqual({ state: 'unseen', hash: H, known: false });
  });
  it('a closed card stops asking; slow is said once', async () => {
    const c = chain({ tx: () => 3, count: () => 3 });
    expect((await watchTx(c.read, H, ME, { pollMs: 1, open: () => false })).state).toBe('unseen');
    expect(c.polls()).toBe(1);
    let slow = 0;
    await watchTx(chain({ tx: () => 3, count: () => 3 }).read, H, ME, { pollMs: 2, waitMs: 30, slowMs: 5, onSlow: () => slow++ });
    expect(slow).toBe(1);
  });
  it('read errors are waited out, not taken as an answer', async () => {
    let n = 0;
    const flaky: TxRead = async (calls) => { if (n++ < 3) throw new Error('relay busy'); return calls.map(() => ({ result: { status: '0x1' } })); };
    expect((await watchTx(flaky, H, ME, { pollMs: 1 })).state).toBe('done');
  });
});

describe('approval effect', () => {
  const data = (amt: bigint) => '0x095ea7b3' + SPENDER.slice(2).padStart(64, '0') + amt.toString(16).padStart(64, '0');
  it('reads approve(spender, amount) and nothing else', () => {
    expect(approveArgs(data(5n))).toEqual({ spender: SPENDER, amount: 5n });
    expect(approveArgs('0xa9059cbb' + '0'.repeat(128))).toBeUndefined();
    expect(approveArgs(data(5n) + '00')).toBeUndefined();
  });
  it('landed when the allowance reads the approved amount (after a lagging read); not landed when it never does', async () => {
    expect(await approvalLanded(chain({ allowance: (i) => (i === 0 ? 0n : 5n) }).read, TOKEN, ME, data(5n), { pollMs: 1 })).toBe(true);
    expect(await approvalLanded(chain({ allowance: () => 0n }).read, TOKEN, ME, data(5n), { pollMs: 1 })).toBe(false);
    expect(await approvalLanded(chain({ allowance: () => 7n }).read, TOKEN, ME, data(0n), { pollMs: 1 })).toBe(false);
    expect(await approvalLanded(chain({ allowance: () => 0n }).read, TOKEN, ME, data(0n), { pollMs: 1 })).toBe(true);
    expect(await approvalLanded(chain({}).read, TOKEN, ME, data(5n), { pollMs: 1 })).toBeUndefined();
    expect(await approvalLanded(chain({}).read, TOKEN, ME, '0x1234', { pollMs: 1 })).toBeUndefined();
  });
  it('allowance(owner, spender) call data', async () => {
    let seen: any;
    await readAllowanceOf(async (c) => { seen = c[0]; return [{ result: '0x01' }]; }, TOKEN, ME, SPENDER);
    expect(seen.params[0]).toEqual({ to: TOKEN, data: '0xdd62ed3e' + ME.slice(2).padStart(64, '0') + SPENDER.slice(2).padStart(64, '0') });
  });
});
