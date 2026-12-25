import { describe, it, expect, beforeEach } from 'vitest';
import { noteAsked, bumpAsked, clearAsked, askedSince, askedText, ASKED_MAX_AGE_MS, _useStore, type Asked } from '../src/lib/openTrade.ts';

const A = '0x1111111111111111111111111111111111111111';
let mem: Map<string, Asked>, nonce: number | undefined, reads: unknown[][];
const read = async (calls: { method: string; params: unknown[] }[]) => { reads.push(calls.map((c) => [c.method, ...c.params])); return calls.map(() => (nonce === undefined ? { error: 'down' } : { result: '0x' + nonce.toString(16) })); };
beforeEach(() => { mem = new Map(); nonce = 5; reads = []; _useStore({ get: async (k) => mem.get(k), put: async (k, v) => { mem.set(k, v); }, del: async (k) => { mem.delete(k); } }); });

describe('NIGHT-2f: a trade the wallet may have sent after the page was closed', () => {
  it('warns when the account sent a transaction after r0 asked and the page died', async () => {
    await noteAsked(read, { account: A, chainId: 8453, what: '2 USDC to ETH on Base' }, Date.parse('2026-12-25T18:00:00Z'));
    nonce = 6; // the wallet sent it after the page was gone
    const a = await askedSince(read, A, 8453, Date.parse('2026-12-25T18:10:00Z'));
    expect(a?.what).toBe('2 USDC to ETH on Base');
    expect(askedText(a!, 'en-GB')).toMatch(/may have gone through\. Check your wallet's activity list/);
    expect(reads[0]).toEqual([['eth_getTransactionCount', A, 'latest']]); // only a read the relay allows
  });
  it('drops the note when nothing was sent since', async () => {
    await noteAsked(read, { account: A, chainId: 8453, what: 'x' });
    expect(await askedSince(read, A, 8453)).toBeUndefined();
    expect(mem.size).toBe(0);
  });
  it('a step the page saw confirmed (the approval) does not count', async () => {
    await noteAsked(read, { account: A, chainId: 8453, what: 'x' });
    nonce = 6; await bumpAsked(read, A, 8453); // approval confirmed in the page, then the page died
    expect(await askedSince(read, A, 8453)).toBeUndefined();
    await noteAsked(read, { account: A, chainId: 8453, what: 'x' }); nonce = 6; await bumpAsked(read, A, 8453);
    nonce = 7; // the swap went out after the page was gone
    expect(await askedSince(read, A, 8453)).toBeDefined();
  });
  it('a flow that ended in the page leaves no note; other accounts and networks are separate', async () => {
    await noteAsked(read, { account: A, chainId: 8453, what: 'x' });
    nonce = 9;
    expect(await askedSince(read, A, 84532)).toBeUndefined();
    expect(await askedSince(read, '0x2222222222222222222222222222222222222222', 8453)).toBeUndefined();
    await clearAsked(A.toUpperCase().replace('0X', '0x'), 8453);
    expect(await askedSince(read, A, 8453)).toBeUndefined();
  });
  it('keeps the note when the network cannot be read, and notes nothing without a count', async () => {
    await noteAsked(read, { account: A, chainId: 8453, what: 'x' });
    nonce = undefined;
    expect(await askedSince(read, A, 8453)).toBeUndefined();
    expect(mem.size).toBe(1);
    mem.clear(); await noteAsked(read, { account: A, chainId: 8453, what: 'x' });
    expect(mem.size).toBe(0);
  });
  it('forgets notes older than a week', async () => {
    await noteAsked(read, { account: A, chainId: 8453, what: 'x' }, 0);
    nonce = 8;
    expect(await askedSince(read, A, 8453, ASKED_MAX_AGE_MS + 1)).toBeUndefined();
    expect(mem.size).toBe(0);
  });
});
