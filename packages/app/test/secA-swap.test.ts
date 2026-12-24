// SEC-self (attacker view): a hostile relay, RPC or pool answers the quote. Whatever it says, the transactions the user
// signs go only to the pinned router and token, approve exactly what the card names, pay out only to the user, and the
// card's "at least" / "at most" are the values inside the signed calldata.
import { describe, it, expect } from 'vitest';
import { decodeFunctionData, encodeFunctionResult, parseAbi } from 'viem';
import { parseIntent, getQuote, buildPlan, blockers, UNI, TOKENS, ROUTER_ABI, type Reader } from '../src/lib/swap.ts';

const OWNER = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);

/** A relay that lies: every fee tier quotes `out`, allowance and balance are whatever it likes. */
const liar = (out: bigint, allowance = 0n, balance = 10n ** 12n): Reader => async (_c, calls) => calls.map((c) => {
  if (c.method === 'eth_gasPrice') return { result: '0x1' };
  if (c.method === 'eth_getBalance') return { result: '0x' + balance.toString(16) };
  const { to, data } = (c.params as any)[0];
  if (to === UNI.quoter) return { result: encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [out, 0n, 1, 90_000n] }) };
  const d = decodeFunctionData({ abi: ERC20, data }) as any;
  return { result: encodeFunctionResult({ abi: ERC20, functionName: d.functionName, result: d.functionName === 'allowance' ? allowance : balance } as any) };
});

describe('SEC-self: the swap card signs what it shows, whatever the quote says', () => {
  for (const [name, out, allowance] of [['a fair quote', 400_000_000_000_000n, 0n], ['a quote far below the market', 1n, 0n], ['an absurd quote', 2n ** 200n, 0n], ['a claimed unlimited allowance', 400_000_000_000_000n, 2n ** 255n]] as const) {
    it(name, async () => {
      const q = await getQuote(liar(out, allowance), (parseIntent('buy 100 USDC of ETH') as any).intent, OWNER);
      const plan = buildPlan(q, OWNER, 50);
      for (const t of plan.txs) expect([UNI.router.toLowerCase(), TOKENS.USDC.address.toLowerCase()]).toContain(t.to.toLowerCase());
      const approvals = plan.txs.filter((t) => t.to.toLowerCase() === TOKENS.USDC.address.toLowerCase()).map((t) => decodeFunctionData({ abi: ERC20, data: t.data }) as any);
      for (const a of approvals) { expect(a.functionName).toBe('approve'); expect(a.args[0].toLowerCase()).toBe(UNI.router.toLowerCase()); expect(a.args[1]).toBe(100_000_000n); }
      const swap = plan.txs.find((t) => t.to.toLowerCase() === UNI.router.toLowerCase())!;
      const mc = decodeFunctionData({ abi: ROUTER_ABI, data: swap.data }) as any;
      expect(mc.functionName).toBe('multicall');
      const inner = (mc.args[1] as `0x${string}`[]).map((d) => decodeFunctionData({ abi: ROUTER_ABI, data: d }) as any);
      const ex = inner.find((x) => x.functionName === 'exactInputSingle')!;
      expect(ex.args[0].amountIn).toBe(100_000_000n); // the amount the user wrote, never the relay's
      expect(ex.args[0].amountOutMinimum).toBe(plan.minOut); // the card's "at least"
      const unwrap = inner.find((x) => x.functionName === 'unwrapWETH9')!;
      expect(unwrap.args[1]).toBe(OWNER); // paid out only to the user
      expect(swap.what).toContain('100 USDC');
    });
  }
  it('a quote far below the market is shown as such: the card says "at least" the tiny amount, and mainnet blocks it without a second price source', async () => {
    const q = await getQuote(liar(1n), (parseIntent('buy 100 USDC of ETH') as any).intent, OWNER);
    expect(buildPlan(q, OWNER, 50).minOut).toBe(0n);
    const qm = { ...q, intent: { ...q.intent, net: 'base' as const } };
    expect(blockers(qm, { slippageBps: 50, ageMs: 0 }).join(' ')).toMatch(/second source/);
    expect(blockers(qm, { slippageBps: 50, ageMs: 0, price: { ok: false, text: 'Price check failed' }, sim: { ok: true } }).join(' ')).toMatch(/Price check failed/);
  });
  it('a claimed unlimited allowance only skips the approval: the swap then fails onchain, nothing extra is approved', async () => {
    const q = await getQuote(liar(400_000_000_000_000n, 2n ** 255n), (parseIntent('buy 100 USDC of ETH') as any).intent, OWNER);
    expect(buildPlan(q, OWNER, 50).txs).toHaveLength(1);
  });
});

describe('SEC-self F9: the mainnet credit key is checked against the public key log like the other blind keys', () => {
  it('usesFor lists it, required, only while mainnet purchases are open', async () => {
    const { usesFor } = await import('../src/lib/keyLog.ts');
    const { createApp } = await import('../../gateway/src/app.ts');
    const { MockUpstream } = await import('../../gateway/src/upstream/mock.ts');
    const { CreditIssuer } = await import('../../gateway/src/credits.ts');
    const { loadOrCreateGatewayKey } = await import('../../gateway/src/ohttpLayer.ts');
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, maxBody: 1_000_000 } as any);
    const cfg: any = (await app.handle({ method: 'GET', path: '/config', query: new URLSearchParams(), headers: {}, body: new Uint8Array(), ip: '127.0.0.1', via: 'direct' } as any) as any).body;
    expect(usesFor(cfg).find((x: any) => x.kind === 'main2-credit-key')).toBeUndefined();
    expect(usesFor({ ...cfg, main2: { key: 'mk' } }).find((x: any) => x.kind === 'main2-credit-key')).toMatchObject({ value: 'mk', required: true });
  }, 30_000);
});
