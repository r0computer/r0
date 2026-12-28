// W-suite B2: send ETH or USDC on Base. The recipient and amount come only from the form; a look-alike of a saved
// address is blocked; limit, balance and simulation are checked before the wallet is asked; every stop says
// "Nothing was sent".
import { describe, it, expect, beforeEach } from 'vitest';
import { encodeFunctionData, encodeFunctionResult, namehash, parseAbi, decodeFunctionData } from 'viem';
import { parseAmount, formatAmount, sendTx, resolveRecipient, sendFunds, simulateSend, sendResultText, type Recipient } from '../src/lib/sendFunds.ts';
import { REGISTRY, clearNameCache } from '../src/lib/names.ts';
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
beforeEach(() => clearNameCache());

describe('amounts and the transaction', () => {
  it('parses only plain decimal amounts', () => {
    expect(parseAmount('12.5', 6)).toBe(12_500_000n);
    expect(parseAmount(' 0.000001 ', 6)).toBe(1n);
    expect(parseAmount('1', 18)).toBe(10n ** 18n);
    for (const bad of ['', '1,000', '1e3', '-1', '0', '0.0', 'ten', '1.2.3', '0x10']) expect(() => parseAmount(bad, 6), bad).toThrow();
    expect(() => parseAmount('0.0000001', 6)).toThrow(/At most 6 digits/);
    expect(formatAmount(12_500_000n, 6)).toBe('12.5');
  });
  it('builds a plain ETH send or USDC.transfer, nothing else', () => {
    expect(sendTx('ETH', FRIEND, 5n)).toEqual({ to: FRIEND, data: '0x', value: 5n });
    const u = sendTx('USDC', FRIEND, 7n);
    expect(u.to.toLowerCase()).toBe(USDC); expect(u.value).toBe(0n);
    expect(u.data).toBe(encodeFunctionData({ abi: parseAbi(['function transfer(address,uint256)']), functionName: 'transfer', args: [FRIEND, 7n] }));
    expect(() => sendTx('USDC', 'friend', 7n)).toThrow(/Nothing was sent/);
  });
});

describe('NIGHT-2g: checksum and contract recipients', () => {
  it('mixed case that does not match the checksum is refused; all lower or the right checksum pass', async () => {
    const good = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', bad = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293Bc';
    await expect(resolveRecipient(node().read, bad, [])).rejects.toThrow(/typo: its upper and lower case letters do not match its checksum\. Check it with the recipient\. Nothing was sent\./);
    for (const a of [good, good.toLowerCase()]) expect((await resolveRecipient(node().read, a, [])).address.toLowerCase()).toBe(good.toLowerCase());
  });
  it("a listed token's own contract or the swap router is blocked, also from the address book", async () => {
    for (const [a, what] of [[USDC, 'USDC token'], ['0x4200000000000000000000000000000000000006', 'WETH token'], ['0x940181a94A35A4569E4529A3CDfB74e38FD98631', 'AERO token'], ['0x2626664c2603336E57B271c5C0b26F421741e481', 'Uniswap router']]) {
      const r = await resolveRecipient(node({ code: { [a.toLowerCase()]: '0x6080' } }).read, a, []);
      expect(r.block, a).toMatch(new RegExp(`is the ${what} contract itself, not a wallet: anything sent there is lost for good\\. Not sent\\.`));
    }
    const picked = await resolveRecipient(node().read, '', [], { address: USDC, label: 'USDC (saved by mistake)' });
    expect(picked.block).toMatch(/USDC token contract itself/);
    const w = wallet();
    await expect(sendFunds(w.eth, node().read, { asset: 'USDC', amount: 1n, to: picked })).rejects.toThrow(/Not sent/);
    expect(sent(w)).toHaveLength(0);
  });
  it('another contract gets a note; a plain or delegated account none; an unreadable one says so', async () => {
    const C = '0x' + '77'.repeat(20);
    expect((await resolveRecipient(node({ code: { [C]: '0x6080604052' } }).read, C, [])).notes.join(' ')).toMatch(/This address is a contract, not a plain wallet\. Smart wallets and exchange deposit addresses can be contracts/);
    expect((await resolveRecipient(node({ code: { [C]: '0xef0100' + '12'.repeat(20) } }).read, C, [])).notes.join(' ')).not.toMatch(/contract/);
    expect((await resolveRecipient(node({ code: { [C]: null } }).read, C, [])).notes.join(' ')).toMatch(/could not check whether this address is a contract/);
    expect((await resolveRecipient(node().read, FRIEND, BOOK)).notes).toEqual([]);
  });
});

describe('resolveRecipient', () => {
  it('an address from the book keeps its label; a new one gets the compare note', async () => {
    const a = await resolveRecipient(node().read, FRIEND, BOOK);
    expect(a).toMatchObject({ how: 'book', label: 'Ada' }); expect(a.notes).toEqual([]);
    const b = await resolveRecipient(node().read, '0x' + '12'.repeat(20), BOOK);
    expect(b.how).toBe('address'); expect(b.notes[0]).toMatch(/not in your address book. Compare every character/);
  });
  it('a look-alike of a saved address is blocked', async () => {
    const r = await resolveRecipient(node().read, LOOKALIKE, BOOK);
    expect(r.block).toMatch(/looks like your saved address "Ada".*Not sent/);
    const w = wallet();
    await expect(sendFunds(w.eth, node().read, { asset: 'USDC', amount: 1n, to: r })).rejects.toThrow(/Not sent/);
    expect(sent(w)).toHaveLength(0);
  });
  it('a Basename resolves on Base, an ENS name on Ethereum; the note says names can change', async () => {
    const n = node({ names: { 'ada.base.eth': FRIEND, 'bob.eth': '0x' + '12'.repeat(20) } });
    const a = await resolveRecipient(n.read, 'Ada.base.eth', BOOK);
    expect(a).toMatchObject({ how: 'name', name: 'ada.base.eth', label: 'Ada', bothWays: false });
    expect(a.address.toLowerCase()).toBe(FRIEND);
    const b = await resolveRecipient(n.read, 'bob.eth', BOOK);
    expect(b.notes.join(' ')).toMatch(/points to this address today.*does not name itself bob.eth back/);
    await expect(resolveRecipient(n.read, 'nobody.base.eth', BOOK)).rejects.toThrow(/no address on Base.*Nothing was sent/);
    // a name pointing at a look-alike is blocked too
    const c = await resolveRecipient(node({ names: { 'evil.base.eth': LOOKALIKE } }).read, 'evil.base.eth', BOOK);
    expect(c.block).toMatch(/looks like your saved address/);
  });
  it('anything else is refused with what to type', async () => {
    for (const x of ['ada', 'vitalik', '0x1234', 'ada.base.eth/x']) await expect(resolveRecipient(node().read, x, BOOK), x).rejects.toThrow(/Type a full address/);
    await expect(resolveRecipient(node().read, 'аda.eth', BOOK)).rejects.toThrow(/"а" \(U\+0430\).*Nothing was sent/); // NIGHT-2s
    await expect(resolveRecipient(node().read, '0x' + '0'.repeat(40), BOOK)).rejects.toThrow(/zero address/);
  });
});

describe('sendFunds', () => {
  it('USDC: limit, balance, simulation, then the one transfer from the wallet on Base', async () => {
    const n = node(), w = wallet({ chain: '0x1' });
    const r = await sendFunds(w.eth, n.read, { asset: 'USDC', amount: 25_000_000n, to: to() }, { pollMs: 1 });
    expect(r.state).toBe('done');
    expect(sendResultText(r, '25 USDC')).toMatch(/^Sent: 25 USDC/);
    expect(sent(w)).toHaveLength(1);
    expect(sent(w)[0].params![0]).toEqual({ from: ME, ...(({ to, data }) => ({ to, data }))(sendTx('USDC', FRIEND, 25_000_000n)), value: '0x0', chainId: '0x2105' });
    expect(w.calls.some((c) => c.method === 'wallet_switchEthereumChain')).toBe(true);
    expect(n.asked.indexOf('eth_simulateV1')).toBeGreaterThan(-1);
  });
  it('ETH: value priced by the feed; above 100 USD stops before the wallet is asked', async () => {
    const w = wallet();
    await expect(sendFunds(w.eth, node({ ethUsd: 3000 }).read, { asset: 'ETH', amount: 4n * 10n ** 16n, to: to() })).rejects.toThrow(/about 120 USD, above r0's limit of 100 USD.*Nothing was sent/);
    await expect(sendFunds(w.eth, node({ ethUsd: null }).read, { asset: 'ETH', amount: 10n ** 15n, to: to() })).rejects.toThrow(/price could not be read.*Nothing was sent/);
    expect(sent(w)).toHaveLength(0);
    const ok = await sendFunds(w.eth, node({ ethUsd: 3000 }).read, { asset: 'ETH', amount: 10n ** 16n, to: to() }, { pollMs: 1 });
    expect(ok.state).toBe('done');
    expect(sent(w)[0].params![0]).toMatchObject({ to: FRIEND, data: '0x', value: '0x' + (10n ** 16n).toString(16) });
  });
  it('not enough balance (ETH keeps room for the fee) stops', async () => {
    const w = wallet();
    await expect(sendFunds(w.eth, node({ usdc: 1_000_000n }).read, { asset: 'USDC', amount: 2_000_000n, to: to() })).rejects.toThrow(/holds 1 USDC on Base: not enough for 2 USDC. Nothing was sent/);
    await expect(sendFunds(w.eth, node({ eth: 10n ** 16n }).read, { asset: 'ETH', amount: 10n ** 16n, to: to() })).rejects.toThrow(/network fee is paid in ETH too/);
    // NIGHT-2x: USDC with no ETH (or too little) for the fee stops before the wallet is asked
    await expect(sendFunds(w.eth, node({ eth: 0n }).read, { asset: 'USDC', amount: 1_000_000n, to: to() })).rejects.toThrow(/holds no ETH on Base, and the network fee for a USDC send is paid in ETH\. Nothing was sent\./);
    await expect(sendFunds(w.eth, node({ eth: 1000n }).read, { asset: 'USDC', amount: 1_000_000n, to: to() })).rejects.toThrow(/holds 0\.000000000000001 ETH on Base, less than the network fee for a USDC send \(up to 0\.0000005 ETH/);
    expect(sent(w)).toHaveLength(0);
  });
  it('a simulation that fails or moves something else stops', async () => {
    const w = wallet();
    await expect(sendFunds(w.eth, node({ sim: { status: '0x0', error: { message: 'transfer amount exceeds balance' } } }).read, { asset: 'USDC', amount: 1n, to: to() })).rejects.toThrow(/copy of Base first and it would fail \(transfer amount exceeds balance\)/);
    await expect(sendFunds(w.eth, node({ sim: { status: '0x1', logs: [] } }).read, { asset: 'USDC', amount: 1n, to: to() })).rejects.toThrow(/would not move 0.000001 USDC/);
    expect(sent(w)).toHaveLength(0);
  });
  it('NIGHT-2ac: a wallet that refuses the transaction with a node error says why in plain words, never "try again" for a revert', async () => {
    const mm = Object.assign(new Error('Internal JSON-RPC error.'), { code: -32603, data: { code: -32000, message: 'insufficient funds for gas * price + value: address 0x7099 have 0 want 21000' } });
    const e1 = await sendFunds(wallet({ fail: mm }).eth, node().read, { asset: 'USDC', amount: 1n, to: to() }).catch((e) => e);
    expect(e1.message).toBe('This account does not have enough ETH on Base for this and its network fee. Nothing was sent. Add a little ETH to the account on Base, then try again.');
    expect(e1.message).not.toMatch(/0x7099|JSON-RPC/);
    const e2 = await sendFunds(wallet({ fail: new Error('execution reverted: ERC20: transfer amount exceeds balance') }).eth, node().read, { asset: 'USDC', amount: 1n, to: to() }).catch((e) => e);
    expect(e2.message).toMatch(/^The account does not hold enough of this token for it\. Nothing was sent\./);
  });
  it('to the wallet itself, a decline, a closed form: nothing sent', async () => {
    await expect(sendFunds(wallet().eth, node().read, { asset: 'USDC', amount: 1n, to: to(ME) })).rejects.toThrow(/wallet itself. Nothing was sent/);
    await expect(sendFunds(wallet({ decline: true }).eth, node().read, { asset: 'USDC', amount: 1n, to: to() })).rejects.toThrow(/^You declined in the wallet. Nothing was sent.$/);
    const w = wallet();
    await expect(sendFunds(w.eth, node().read, { asset: 'USDC', amount: 1n, to: to() }, { open: () => false })).rejects.toThrow(/Nothing was sent/);
    expect(sent(w)).toHaveLength(0);
  });
  it('NIGHT-2aa: a wallet that closes with null or 0x instead of a hash is said at once, not watched', async () => {
    for (const hash of [null, '0x', '']) {
      const n = node();
      await expect(sendFunds(wallet({ hash }).eth, n.read, { asset: 'USDC', amount: 1n, to: to() }, { pollMs: 1 }))
        .rejects.toThrow(/^The wallet closed without giving a transaction hash, so r0 cannot follow it\. If you did not confirm, nothing was sent; if you did, check the wallet's activity list/);
    }
  });
  it('reverted and unseen are said plainly', async () => {
    const r = await sendFunds(wallet().eth, node({ receipt: '0x0' }).read, { asset: 'USDC', amount: 1n, to: to() }, { pollMs: 1 });
    expect(sendResultText(r, '1 USDC')).toMatch(/reverted\): nothing was moved/);
    const u = await sendFunds(wallet().eth, node({ receipt: null }).read, { asset: 'USDC', amount: 1n, to: to() }, { pollMs: 1, waitMs: 15 });
    expect(sendResultText(u, '1 USDC')).toMatch(/has not seen this transaction after 10 minutes.*before sending again/);
  });
  it('NIGHT-2e: a send sped up or cancelled in the wallet is judged by the recipient balance', async () => {
    const sped = await sendFunds(wallet().eth, node({ replaced: true, friendAfter: 100n + 5n }).read, { asset: 'USDC', amount: 5n, to: to() }, { pollMs: 1 });
    expect(sped).toEqual({ state: 'replaced', hash: '0x' + '34'.repeat(32), arrived: true });
    expect(sendResultText(sped, '0.000005 USDC')).toMatch(/replaced this transaction.*0.000005 USDC arrived/);
    const cancelled = await sendFunds(wallet().eth, node({ replaced: true, friendAfter: 100n }).read, { asset: 'USDC', amount: 5n, to: to() }, { pollMs: 1 });
    expect(cancelled).toMatchObject({ state: 'replaced', arrived: false });
    expect(sendResultText(cancelled, '0.000005 USDC')).toMatch(/did not go up \(it was probably a cancel\): nothing was moved/);
  });
  it('the simulation check reads the Transfer of exactly that amount to that address', async () => {
    const wrongTo = node({ sim: { status: '0x1', logs: [{ address: USDC, topics: [TRANSFER, pad(ME), pad(LOOKALIKE)], data: pad('0x1') }] } });
    expect((await simulateSend(wrongTo.read, 'USDC', ME, FRIEND, 1n)).ok).toBe(false);
    expect((await simulateSend(node().read, 'USDC', ME, FRIEND, 1n)).ok).toBe(true);
  });
});
