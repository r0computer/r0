// W-suite B1: revoke one approval. The only transaction is approve(spender, 0) on a listed token; every stop before the
// wallet is asked says "Nothing was sent"; after sending, the receipt and the allowance read back decide the sentence.
import { describe, it, expect } from 'vitest';
import { revokeTx, revokeApproval, resultText, simulateRevoke } from '../src/lib/revoke.ts';
import type { Reader } from '../src/lib/walletInsight.ts';

const ME = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', OTHER = '0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', SPENDER = '0x' + 'bb'.repeat(20);
const pad = (a: string) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925';
(globalThis as any).__r0WalletWaitMs = 200;

function node(o: { allowance?: (n: number) => string | undefined; sim?: any; receipt?: string | null; nonce?: number; count?: number } = {}) {
  const asked: string[] = []; let reads = 0;
  const read: Reader = async (_chain, calls) => calls.map((c) => {
    asked.push(c.method);
    if (c.method === 'eth_call') { const v = (o.allowance ?? (() => '0x' + 'f'.repeat(64)))(reads++); return v === undefined ? { error: 'no' } : { result: v }; }
    if (c.method === 'eth_simulateV1') return { result: [o.sim ?? { status: '0x1', logs: [{ address: USDC, topics: [APPROVAL, pad(ME), pad(SPENDER)], data: '0x' + '0'.repeat(64) }] }] }; // shape after the gateway's trimSimulation
    if (c.method === 'eth_getTransactionReceipt') return { result: o.receipt === null ? null : { status: o.receipt ?? '0x1' } };
    if (c.method === 'eth_getTransactionByHash') return o.nonce === undefined ? { error: 'no such transaction' } : { result: { nonce: '0x' + o.nonce.toString(16) } };
    if (c.method === 'eth_getTransactionCount') return { result: '0x' + (o.count ?? 0).toString(16) };
    return { error: 'unexpected' };
  });
  return { read, asked };
}
function wallet(o: { acct?: string; chain?: string; decline?: boolean; refuseSwitch?: boolean } = {}) {
  const calls: { method: string; params?: unknown[] }[] = []; let chain = o.chain ?? '0x2105';
  const err = (code: number, m: string) => Object.assign(new Error(m), { code });
  return { calls, eth: { request: async ({ method, params }: { method: string; params?: unknown[] }) => {
    calls.push({ method, params });
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [o.acct ?? ME];
    if (method === 'eth_chainId') return chain;
    if (method === 'wallet_switchEthereumChain') { if (o.refuseSwitch) throw err(4001, 'User rejected'); chain = (params![0] as any).chainId; return null; }
    if (method === 'eth_sendTransaction') { if (o.decline) throw err(4001, 'User denied transaction signature.'); return '0x' + '12'.repeat(32); }
    throw err(4200, 'unsupported');
  } } };
}
const sent = (w: ReturnType<typeof wallet>) => w.calls.filter((c) => c.method === 'eth_sendTransaction');
const A = { token: USDC, spender: SPENDER };

describe('revokeTx', () => {
  it('builds approve(spender, 0) on the listed token, nothing else', () => {
    const t = revokeTx('base', A);
    expect(t.to.toLowerCase()).toBe(USDC);
    expect(t.data).toBe('0x095ea7b3' + '0'.repeat(24) + 'bb'.repeat(20) + '0'.repeat(64));
    expect(t.chainId).toBe(8453);
    expect(revokeTx('ethereum', { token: '0xdAC17F958D2ee523a2206206994597C13D831ec7', spender: SPENDER }).chainId).toBe(1);
  });
  it('refuses tokens outside the fixed list and bad spenders', () => {
    expect(() => revokeTx('base', { token: '0x' + 'cc'.repeat(20), spender: SPENDER })).toThrow(/not on r0's list.*Nothing was sent/);
    expect(() => revokeTx('ethereum', A)).toThrow(/not on r0's list/); // Base USDC is not an Ethereum token
    expect(() => revokeTx('base', { token: USDC, spender: '0x' + '0'.repeat(40) })).toThrow(/Nothing was sent/);
    expect(() => revokeTx('base', { token: USDC, spender: 'bb' })).toThrow(/Nothing was sent/);
  });
});

describe('revokeApproval', () => {
  it('sends the one transaction from the checked account and reads the allowance back as zero', async () => {
    const n = node({ allowance: (i) => (i === 0 ? '0x' + 'f'.repeat(64) : '0x0') }), w = wallet();
    const steps: string[] = [];
    const r = await revokeApproval(w.eth, n.read, ME, 'base', A, { pollMs: 1, onStep: (s) => steps.push(s) });
    expect(r).toEqual({ state: 'done', hash: '0x' + '12'.repeat(32), after: 0n });
    expect(resultText(r, 'USDC', 'base')).toMatch(/^Revoked on Base/);
    const tx = sent(w)[0].params![0] as any;
    expect(sent(w)).toHaveLength(1);
    expect(tx).toEqual({ from: ME, to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', data: revokeTx('base', A).data, value: '0x0', chainId: '0x2105' });
    expect(steps).toEqual(['checking', 'sign', 'mining']);
    expect(n.asked.indexOf('eth_simulateV1')).toBeLessThan(n.asked.indexOf('eth_getTransactionReceipt'));
  });
  it('a different wallet account stops before anything is asked', async () => {
    const n = node(), w = wallet({ acct: OTHER });
    await expect(revokeApproval(w.eth, n.read, ME, 'base', A)).rejects.toThrow(/belong to 0x7099.*Nothing was sent/);
    expect(sent(w)).toHaveLength(0);
  });
  it('switches the wallet to the approval\'s network; a refused switch sends nothing', async () => {
    const w = wallet({ chain: '0x1' });
    await revokeApproval(w.eth, node({ allowance: (i) => (i ? '0x0' : '0x5') }).read, ME, 'base', A, { pollMs: 1 });
    expect(w.calls.some((c) => c.method === 'wallet_switchEthereumChain')).toBe(true);
    const w2 = wallet({ chain: '0x1', refuseSwitch: true });
    await expect(revokeApproval(w2.eth, node().read, ME, 'base', A)).rejects.toThrow(/stayed on Ethereum. Nothing was sent/);
    expect(sent(w2)).toHaveLength(0);
  });
  it('already zero today: nothing to send', async () => {
    const w = wallet();
    const r = await revokeApproval(w.eth, node({ allowance: () => '0x0' }).read, ME, 'base', A);
    expect(r.state).toBe('already');
    expect(resultText(r, 'USDC', 'base')).toMatch(/Nothing was sent/);
    expect(sent(w)).toHaveLength(0);
  });
  it('an unreadable allowance or a failing simulation stops before the wallet is asked', async () => {
    const w = wallet();
    await expect(revokeApproval(w.eth, node({ allowance: () => undefined }).read, ME, 'base', A)).rejects.toThrow(/could not be read.*Nothing was sent/);
    await expect(revokeApproval(w.eth, node({ sim: { status: '0x0', error: 'execution reverted' } }).read, ME, 'base', A)).rejects.toThrow(/copy of Base first and it would fail.*Nothing was sent/);
    // succeeds but does not zero it (a token that ignores approve(x, 0))
    await expect(revokeApproval(w.eth, node({ sim: { status: '0x1', logs: [] } }).read, ME, 'base', A)).rejects.toThrow(/would not set the allowance to zero/);
    expect(sent(w)).toHaveLength(0);
  });
  it('a decline in the wallet says nothing was sent', async () => {
    const w = wallet({ decline: true });
    await expect(revokeApproval(w.eth, node().read, ME, 'base', A)).rejects.toThrow(/^You declined in the wallet. Nothing was sent.$/);
  });
  it('a closed sheet stops before the wallet is asked to send', async () => {
    const w = wallet();
    await expect(revokeApproval(w.eth, node().read, ME, 'base', A, { open: () => false })).rejects.toThrow(/Nothing was sent/);
    expect(sent(w)).toHaveLength(0);
  });
  it('reverted, unseen and approved-again results are said plainly', async () => {
    expect((await revokeApproval(wallet().eth, node({ receipt: '0x0' }).read, ME, 'base', A, { pollMs: 1 })).state).toBe('reverted');
    const u = await revokeApproval(wallet().eth, node({ receipt: null }).read, ME, 'base', A, { pollMs: 1, waitMs: 20 });
    expect(u.state).toBe('unseen');
    expect(resultText(u, 'USDC', 'base')).toMatch(/has not seen this transaction after 10 minutes: your wallet may have dropped it/);
    const k = await revokeApproval(wallet().eth, node({ receipt: null, nonce: 4, count: 4 }).read, ME, 'base', A, { pollMs: 1, waitMs: 20 });
    expect(k).toMatchObject({ state: 'unseen', known: true });
    expect(resultText(k, 'USDC', 'base')).toMatch(/not confirmed after 10 minutes. It may still land/);
    const again = await revokeApproval(wallet().eth, node().read, ME, 'base', A, { pollMs: 1 });
    expect(resultText(again, 'USDC', 'base')).toMatch(/approved it after/);
  });
  it('NIGHT-2e: sped up or cancelled in the wallet (nonce used, no receipt for the hash): judged by the allowance', async () => {
    // first read is the check before sending (unlimited), then 0: the replacement revoked it
    const sped = await revokeApproval(wallet().eth, node({ receipt: null, nonce: 4, count: 5, allowance: (i) => (i === 0 ? '0x' + 'f'.repeat(64) : '0x0') }).read, ME, 'base', A, { pollMs: 1 });
    expect(sped).toEqual({ state: 'replaced', hash: '0x' + '12'.repeat(32), after: 0n });
    expect(resultText(sped, 'USDC', 'base')).toMatch(/replaced this transaction.*allowance is 0 now/);
    const cancelled = await revokeApproval(wallet().eth, node({ receipt: null, nonce: 4, count: 5 }).read, ME, 'base', A, { pollMs: 1 });
    expect(cancelled.state).toBe('replaced');
    expect(resultText(cancelled, 'USDC', 'base')).toMatch(/did not change \(it was probably a cancel\)\. Tap Revoke to try again/);
  });
  it('the simulation must show Approval(owner, spender, 0) from that token', async () => {
    const t = revokeTx('base', A);
    const other = node({ sim: { status: '0x1', logs: [{ address: '0x' + 'cc'.repeat(20), topics: [APPROVAL, pad(ME), pad(SPENDER)], data: '0x0' }] } });
    expect((await simulateRevoke(other.read, t, ME)).ok).toBe(false);
    const nonzero = node({ sim: { status: '0x1', logs: [{ address: USDC, topics: [APPROVAL, pad(ME), pad(SPENDER)], data: '0x01' }] } });
    expect((await simulateRevoke(nonzero.read, t, ME)).ok).toBe(false);
    expect((await simulateRevoke(node().read, t, ME)).ok).toBe(true);
  });
});
