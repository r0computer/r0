// NIGHT-2ad: a send the wallet may have sent after r0's page was gone (a phone closes the page while the wallet app
// is open). Like a trade (NIGHT-2f), the send notes in the vault which account was asked, for what, and its
// transaction count, right before the wallet is asked; the next send card reads it and waits for "I checked my wallet".
import { describe, it, expect, beforeEach } from 'vitest';
import { encodeFunctionResult, namehash, parseAbi, decodeFunctionData } from 'viem';
import { sendFunds, type Recipient } from '../src/lib/sendFunds.ts';
import { REGISTRY, clearNameCache } from '../src/lib/names.ts';
import { _useStore, askedSince, askedText, type Asked } from '../src/lib/openTrade.ts';
import type { Reader } from '../src/lib/walletInsight.ts';

const ME = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8', FRIEND = '0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc';
const LOOKALIKE = '0x3c44' + 'ee'.repeat(16) + '93bc';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const ETH_FEED = '0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70', USDC_FEED = '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b';
const RESOLVER = '0x' + 'ab'.repeat(20);
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = (a: string) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const AGG = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const REG = parseAbi(['function resolver(bytes32 node) view returns (address)']);
const RES = parseAbi(['function addr(bytes32 node) view returns (address)', 'function name(bytes32 node) view returns (string)']);
const feed = (usd: number) => encodeFunctionResult({ abi: AGG, functionName: 'latestRoundData', result: [1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(Math.floor(Date.now() / 1000) - 60), 1n] });
(globalThis as any).__r0WalletWaitMs = 200;

function node(o: { usdc?: bigint; eth?: bigint; ethUsd?: number | null; sim?: any; receipt?: string | null; names?: Record<string, string>; replaced?: boolean; friendAfter?: bigint; code?: Record<string, string | null> } = {}) {
  const asked: string[] = []; let friendReads = 0;
  const read: Reader = async (chain, calls) => calls.map((c: any) => {
    asked.push(c.method);
    if (c.method === 'eth_getBalance') return { result: '0x' + (o.eth ?? 10n ** 18n).toString(16) };
    if (c.method === 'eth_gasPrice') return { result: '0x' + (5_000_000n).toString(16) };
    if (c.method === 'eth_call') {
      const { to, data } = c.params[0]; const t = to.toLowerCase();
      if (t === ETH_FEED) return o.ethUsd === null ? { error: 'x' } : { result: feed(o.ethUsd ?? 3000) };
      if (t === USDC_FEED) return { result: feed(1) };
      // NIGHT-2e: the recipient's USDC balance: 100 before the send, then friendAfter
      if (t === USDC && data.startsWith('0x70a08231') && o.friendAfter !== undefined && data.slice(-40) === FRIEND.slice(2).toLowerCase()) return { result: '0x' + (friendReads++ === 0 ? 100n : o.friendAfter).toString(16) };
      if (t === USDC && data.startsWith('0x70a08231')) return { result: '0x' + (o.usdc ?? 500n * 10n ** 6n).toString(16) };
      // name records: forward only, for names in o.names (name -> address), on the chain of that name
      const reg = REGISTRY[chain].registry.toLowerCase();
      if (t === reg) {
        const node = decodeFunctionData({ abi: REG, data }).args[0];
        const hit = Object.keys(o.names ?? {}).find((n) => namehash(n) === node);
        return { result: encodeFunctionResult({ abi: REG, functionName: 'resolver', result: (hit ? RESOLVER : '0x' + '0'.repeat(40)) as `0x${string}` }) };
      }
      if (t === RESOLVER) {
        const d = decodeFunctionData({ abi: RES, data });
        const hit = Object.entries(o.names ?? {}).find(([n]) => namehash(n) === d.args[0]);
        return d.functionName === 'addr' && hit ? { result: encodeFunctionResult({ abi: RES, functionName: 'addr', result: hit[1] as `0x${string}` }) } : { result: '0x' };
      }
      return { result: '0x' };
    }
    if (c.method === 'eth_simulateV1') {
      const call = c.params[0].blockStateCalls[0].calls[0];
      if (o.sim) return { result: [o.sim] };
      if (call.to.toLowerCase() !== USDC) return { result: [{ status: '0x1', logs: [] }] };
      const d = decodeFunctionData({ abi: parseAbi(['function transfer(address,uint256)']), data: call.data });
      return { result: [{ status: '0x1', logs: [{ address: USDC, topics: [TRANSFER, pad(call.from), pad(d.args[0])], data: '0x' + d.args[1].toString(16).padStart(64, '0') }] }] };
    }
    if (c.method === 'eth_getTransactionReceipt') return { result: o.replaced || o.receipt === null ? null : { status: o.receipt ?? '0x1' } };
    if (c.method === 'eth_getTransactionByHash') return o.replaced ? { result: { nonce: '0x9' } } : { error: 'no such transaction' };
    if (c.method === 'eth_getTransactionCount') return { result: '0xa' };
    if (c.method === 'eth_getCode') { const v = o.code?.[String(c.params[0]).toLowerCase()]; return v === null ? { error: 'down' } : { result: v ?? '0x' }; }
    return { error: 'unexpected ' + c.method };
  });
  return { read, asked };
}
function wallet(o: { acct?: string; chain?: string; decline?: boolean; hash?: unknown; fail?: unknown } = {}) {
  const calls: { method: string; params?: any[] }[] = []; let chain = o.chain ?? '0x2105';
  const err = (code: number, m: string) => Object.assign(new Error(m), { code });
  return { calls, eth: { request: async ({ method, params }: { method: string; params?: any[] }) => {
    calls.push({ method, params });
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [o.acct ?? ME];
    if (method === 'eth_chainId') return chain;
    if (method === 'wallet_switchEthereumChain') { chain = params![0].chainId; return null; }
    if (method === 'eth_sendTransaction') { if (o.decline) throw err(4001, 'User denied'); if (o.fail) throw o.fail; return 'hash' in o ? o.hash : '0x' + '34'.repeat(32); }
    throw err(4200, 'unsupported');
  } } };
}
const sent = (w: ReturnType<typeof wallet>) => w.calls.filter((c) => c.method === 'eth_sendTransaction');
const BOOK = [{ address: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', label: 'Ada' }];
const to = (address = FRIEND): Recipient => ({ address, how: 'book', label: 'Ada', notes: [] });
let mem: Map<string, Asked>;
beforeEach(() => { clearNameCache(); mem = new Map(); _useStore({ get: async (k) => mem.get(k), put: async (k, v) => { mem.set(k, v); }, del: async (k) => { mem.delete(k); } }); });

describe('NIGHT-2ad: a send noted before the wallet is asked', () => {
  it('the note is written before eth_sendTransaction, with the amount, short address and kind send', async () => {
    const n = node(); let atSend: Asked | undefined;
    const w = wallet(); const req = w.eth.request;
    w.eth.request = async (a: any) => { if (a.method === 'eth_sendTransaction') atSend = [...mem.values()][0]; return req(a); };
    await sendFunds(w.eth, n.read, { asset: 'USDC', amount: 25_000_000n, to: to() }, { pollMs: 1 });
    expect(atSend).toMatchObject({ account: ME, chainId: 8453, nonce: 10, what: '25 USDC to 0x3c44…93bc on Base', kind: 'send' });
  });
  it('no note when a check stops the send before the wallet is asked', async () => {
    const w = wallet();
    await expect(sendFunds(w.eth, node({ usdc: 1n }).read, { asset: 'USDC', amount: 25_000_000n, to: to() })).rejects.toThrow(/Nothing was sent/);
    expect(mem.size).toBe(0);
  });
  it('the next card: a send since then is a plain warning about the send; no new transaction drops the note', async () => {
    const w = wallet();
    await sendFunds(w.eth, node().read, { asset: 'USDC', amount: 25_000_000n, to: to() }, { pollMs: 1 });
    let nonce = 11;
    const later = async (calls: { method: string; params: unknown[] }[]) => calls.map(() => ({ result: '0x' + nonce.toString(16) }));
    const a = await askedSince(later, ME, 8453);
    expect(askedText(a!, 'en-GB')).toMatch(/r0 asked your wallet for "25 USDC to 0x3c44…93bc on Base", and r0 was closed before the wallet answered\. .*so that send may have gone through\. Check your wallet's activity list and your balance before you send again\.$/);
    nonce = 10;
    expect(await askedSince(later, ME, 8453)).toBeUndefined();
    expect(mem.size).toBe(0);
  });
  it('a trade note keeps its words', () => {
    expect(askedText({ account: ME, chainId: 8453, nonce: 1, what: '2 USDC to ETH on Base', at: '2026-12-28T08:00:00Z' }, 'en-GB')).toMatch(/so that trade may have gone through\. .*before you trade again\.$/);
  });
});
