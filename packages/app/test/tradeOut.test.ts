// W-trade-out: "buy 0.1 eth" is an exact amount bought (exact-output quote, at most the quote plus slippage paid, the
// approval set back to 0, unused ETH refunded). W-trade-ref: the price-impact reference never drops below a small fixed
// size per token, so tiny trades of 8-decimal tokens are not blocked as "impact could not be measured".
import { describe, it, expect } from 'vitest';
import { decodeFunctionData, encodeFunctionData, encodeFunctionResult, parseAbi } from 'viem';
import { parseOrder, finish } from '../src/lib/tradeOrder.ts';
import { getQuote, buildPlan, blockers, cardLines, impactBps, maxInFor, movedText, refSize, NETS, ROUTER_ABI, type Reader, type Intent } from '../src/lib/swap.ts';
import { parseInput, sortedFlags } from '../src/lib/txExplain.ts';

const B = NETS.base, OWNER = '0x' + '12'.repeat(20);
const QI = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)']);
const QO = parseAbi(['function quoteExactOutputSingle((address tokenIn,address tokenOut,uint256 amount,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountIn,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);

/** Fake Base: 1 ETH = 4000 USDC, 1 cbBTC = 100,000 USDC at the 0.05% pool; the 0.3% pool is 1% worse. Every quote
 *  also loses `slope` bps per unit of `per` traded, so a big trade has a measurable impact. */
function fakeBase(o: { allowance?: bigint; balance?: bigint; ethBalance?: bigint } = {}) {
  const seen: { method: string; data?: string }[] = [];
  const price: Record<string, number> = { [B.tokens.ETH.address]: 4000, [B.tokens.USDC.address]: 1, [B.tokens.cbBTC.address]: 100_000 };
  const dec: Record<string, number> = { [B.tokens.ETH.address]: 18, [B.tokens.USDC.address]: 6, [B.tokens.cbBTC.address]: 8 };
  const usd = (t: string, v: bigint) => (Number(v) / 10 ** dec[t]) * price[t];
  const units = (t: string, u: number) => BigInt(Math.round((u / price[t]) * 10 ** dec[t]));
  const worse = (fee: number, sizeUsd: number) => (fee === 500 ? 1 : 0.99) * (1 - sizeUsd / 10_000_000); // 1% per 100k USD
  const read: Reader = async (_c, calls) => calls.map((c) => {
    seen.push({ method: c.method, data: (c.params as any)[0]?.data });
    if (c.method === 'eth_gasPrice') return { result: '0x' + (10_000_000n).toString(16) };
    if (c.method === 'eth_getBalance') return { result: '0x' + (o.ethBalance ?? 10n ** 18n).toString(16) };
    if (c.method === 'eth_getCode') return { result: '0x' };
    const { to, data } = (c.params as any)[0];
    if (to === B.quoter) {
      const sel = data.slice(0, 10), fn = sel === encodeFunctionData({ abi: QO, functionName: 'quoteExactOutputSingle', args: [{ tokenIn: B.tokens.USDC.address, tokenOut: B.tokens.ETH.address, amount: 1n, fee: 500, sqrtPriceLimitX96: 0n }] }).slice(0, 10) ? 'out' : 'in';
      const p = (fn === 'out' ? decodeFunctionData({ abi: QO, data }) : decodeFunctionData({ abi: QI, data })).args![0] as any;
      if (p.fee !== 500 && p.fee !== 3000) return { error: 'execution reverted' };
      if (fn === 'in') {
        const u = usd(p.tokenIn, p.amountIn), out = units(p.tokenOut, u * worse(p.fee, u));
        return out > 0n ? { result: encodeFunctionResult({ abi: QI, functionName: 'quoteExactInputSingle', result: [out, 0n, 1, 120_000n] }) } : { result: '0x' };
      }
      const u = usd(p.tokenOut, p.amount), inn = units(p.tokenIn, u / worse(p.fee, u));
      return { result: encodeFunctionResult({ abi: QO, functionName: 'quoteExactOutputSingle', result: [inn, 0n, 1, 130_000n] }) };
    }
    const d = decodeFunctionData({ abi: ERC20, data }) as any;
    if (d.functionName === 'allowance') return { result: encodeFunctionResult({ abi: ERC20, functionName: 'allowance', result: o.allowance ?? 0n }) };
    return { result: encodeFunctionResult({ abi: ERC20, functionName: 'balanceOf', result: o.balance ?? 10_000n * 10n ** 6n }) };
  });
  return { read, seen };
}
const order = (t: string) => { const o = parseOrder(t, 'base'); if (o?.kind !== 'order') throw new Error(t + ': ' + o?.kind); return o.intent; };

describe('W-trade-out: typed exact amounts out', () => {
  it('reads the amount bought in English and Turkish, asks only for the paying token', () => {
    expect(order('buy 0.1 eth with usdc')).toMatchObject({ pay: 'USDC', receive: 'ETH', out: 10n ** 17n, amountIn: 0n, net: 'base' });
    expect(order('buy 100 usdc with eth')).toMatchObject({ pay: 'ETH', receive: 'USDC', out: 100_000_000n });
    const ask = parseOrder('0,1 eth al', 'base');
    expect(ask).toMatchObject({ kind: 'ask', missing: ['pay'], question: 'Buy 0,1 ETH: pay with which token?' });
    if (ask?.kind !== 'ask') throw new Error();
    expect(finish({ ...ask.draft, pay: 'USDC' })).toMatchObject({ kind: 'order', intent: { pay: 'USDC', receive: 'ETH', out: 10n ** 17n } });
    expect(finish({ ...ask.draft, pay: 'ETH' })).toMatchObject({ kind: 'refuse', text: 'Pick two different tokens.' });
  });
  it('never guesses: commas, decimals, zero, look-alikes', () => {
    expect(parseOrder('buy 1,000 usdc with eth', 'base')).toMatchObject({ kind: 'refuse', text: expect.stringMatching(/without the comma/) });
    expect(parseOrder('buy 0.000000001 cbbtc with usdc', 'base')).toMatchObject({ kind: 'refuse', text: expect.stringMatching(/cbBTC has 8 decimals/) });
    expect(parseOrder('buy 0 eth with usdc', 'base')).toMatchObject({ kind: 'refuse', text: expect.stringMatching(/more than zero/) });
    expect(parseOrder('buy 0.1 btc with usdc', 'base')).toMatchObject({ kind: 'pick', draft: { outAmount: '0.1' } });
    expect(parseOrder('buy 0.1 pepe with usdc', 'base')).toMatchObject({ kind: 'refuse', text: expect.stringMatching(/not on r0's list/) });
    // questions stay questions
    for (const t of ['should i buy 0.1 eth?', 'how do i buy 0.1 eth', 'can i buy 0.1 eth with usdc']) expect(parseOrder(t, 'base'), t).toBeUndefined();
  });
});

describe('W-trade-out: quote and plan', () => {
  it('quotes the least paid over the fee tiers and a reference for the impact, in one trip', async () => {
    const f = fakeBase();
    const q = await getQuote(f.read, order('buy 0.1 eth with usdc'), OWNER);
    expect(q.fee).toBe(500);
    expect(q.amountOut).toBe(10n ** 17n);
    expect(q.intent.amountIn).toBeGreaterThan(400_000_000n - 1n);
    expect(q.intent.amountIn).toBeLessThan(401_000_000n);
    expect(q.intent.amount).toBe((Number(q.intent.amountIn) / 1e6).toString());
    expect(q.ref).toMatchObject({ amountOut: 2n * 10n ** 15n }); // 0.002 ETH reference, not a thousandth (0.0001)
    const i = impactBps(q)!;
    expect(i).toBeGreaterThanOrEqual(0);
    expect(i).toBeLessThan(10);
    expect(f.seen.filter((x) => x.method === 'eth_call').length).toBe(4 + 2 + 4); // quotes, allowance+balance, reference
  });
  it('USDC -> ETH: approve the most it can take, swap for exactly the amount, unwrap, set the approval back to 0', async () => {
    const q = await getQuote(fakeBase().read, order('buy 0.1 eth with usdc'), OWNER);
    const plan = buildPlan(q, OWNER, 50, 1_800_000_000);
    const maxIn = (q.intent.amountIn * 10_050n + 9_999n) / 10_000n;
    expect(plan.maxIn).toBe(maxIn);
    expect(maxInFor(q, 50)).toBe(maxIn);
    expect(plan.minOut).toBe(10n ** 17n);
    expect(plan.txs).toHaveLength(3);
    expect(decodeFunctionData({ abi: ERC20, data: plan.txs[0].data }).args).toEqual([B.router, maxIn]);
    const mc = decodeFunctionData({ abi: ROUTER_ABI, data: plan.txs[1].data }) as any;
    const [swap, unwrap] = (mc.args[1] as `0x${string}`[]).map((d) => decodeFunctionData({ abi: ROUTER_ABI, data: d }) as any);
    expect(swap.functionName).toBe('exactOutputSingle');
    expect(swap.args[0]).toMatchObject({ tokenIn: B.tokens.USDC.address, tokenOut: B.tokens.ETH.address, fee: 500, recipient: '0x0000000000000000000000000000000000000002', amountOut: 10n ** 17n, amountInMaximum: maxIn });
    expect(unwrap.args).toEqual([10n ** 17n, OWNER]);
    expect(plan.txs[1].value).toBe(0n);
    expect(decodeFunctionData({ abi: ERC20, data: plan.txs[2].data }).args).toEqual([B.router, 0n]);
    expect(plan.txs[2].what).toMatch(/back to 0/);
    // The device's own checks flag nothing on any of the three
    for (const t of plan.txs) expect(sortedFlags(parseInput(JSON.stringify({ to: t.to, data: t.data, chainId: 8453 }), 'base')).filter((x) => x.level !== 'info'), t.what).toEqual([]);
    const card = Object.fromEntries(cardLines(q, plan, 50));
    expect(card['You receive']).toBe('exactly 0.1 ETH (the amount you typed)');
    expect(card['At most (after slippage)']).toMatch(/^\d+\.\d+ USDC$/);
    expect(card['Transactions to sign']).toMatch(/1\. Approve at most .* 2\. Swap at most .* for exactly 0\.1 ETH; 3\. Set the router's USDC approval back to 0/);
  });
  it('an allowance already high enough: no approval and no reset', async () => {
    const q = await getQuote(fakeBase({ allowance: 10n ** 12n }).read, order('buy 0.1 eth with usdc'), OWNER);
    expect(buildPlan(q, OWNER, 50).txs).toHaveLength(1);
  });
  it('ETH -> USDC: sends at most the quote plus slippage and refunds the rest in the same call', async () => {
    const q = await getQuote(fakeBase().read, order('buy 100 usdc with eth'), OWNER);
    const plan = buildPlan(q, OWNER, 100);
    expect(plan.txs).toHaveLength(1);
    expect(plan.txs[0].value).toBe(plan.maxIn);
    const mc = decodeFunctionData({ abi: ROUTER_ABI, data: plan.txs[0].data }) as any;
    const inner = (mc.args[1] as `0x${string}`[]).map((d) => (decodeFunctionData({ abi: ROUTER_ABI, data: d }) as any));
    expect(inner.map((x) => x.functionName)).toEqual(['exactOutputSingle', 'refundETH']);
    expect(inner[0].args[0]).toMatchObject({ recipient: OWNER, amountOut: 100_000_000n, amountInMaximum: plan.maxIn });
    expect(Object.fromEntries(cardLines(q, plan, 100))['At most (after slippage)']).toMatch(/unused ETH comes back/);
  });
  it('limits use the most the trade can take: balance, per-trade cap, a fresh quote that costs more', async () => {
    const i = order('buy 0.1 eth with usdc');
    const q = await getQuote(fakeBase({ balance: 400_500_000n }).read, i, OWNER);
    const b = blockers(q, { capUsdc: 1000, slippageBps: 50, price: { ok: true }, sim: { ok: true } });
    expect(b.some((x) => /less than 40\d\.\d+ \(the most this trade can take\)/.test(x)), b.join('|')).toBe(true);
    expect(blockers(q, { capUsdc: 401, slippageBps: 50, price: { ok: true }, sim: { ok: true } }).some((x) => /above your per-trade limit of 401 USDC/.test(x))).toBe(true);
    const ok = await getQuote(fakeBase().read, i, OWNER);
    expect(blockers(ok, { capUsdc: 1000, slippageBps: 50, price: { ok: true }, sim: { ok: true } })).toEqual([]);
    const shown = buildPlan(ok, OWNER, 50);
    const dearer = { ...ok, intent: { ...ok.intent, amountIn: ok.intent.amountIn + 2_000_000n } };
    expect(movedText(dearer, buildPlan(dearer, OWNER, 50), ok, shown)).toMatch(/you would now pay up to .* USDC instead of .* USDC/);
    expect(movedText(ok, buildPlan(ok, OWNER, 50), ok, shown)).toBeUndefined();
  });
  it('the decoder flags an exact-output swap with no real maximum in', () => {
    const swap = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'exactOutputSingle', args: [{ tokenIn: B.tokens.USDC.address, tokenOut: B.tokens.ETH.address, fee: 500, recipient: OWNER as `0x${string}`, amountOut: 1n, amountInMaximum: 2n ** 255n, sqrtPriceLimitX96: 0n }] });
    expect(sortedFlags(parseInput(JSON.stringify({ to: B.router, data: swap, chainId: 8453 }), 'base')).some((f) => /maximum amount in has no real limit/.test(f.text))).toBe(true);
  });
});

describe('W-trade-ref: reference size for the price impact', () => {
  it('a thousandth of the amount, never below about 5 USD, never above the amount', () => {
    expect(refSize(B.tokens.cbBTC, 10n ** 8n)).toBe(100_000n);      // 1 cbBTC: a thousandth
    expect(refSize(B.tokens.cbBTC, 1_000_000n)).toBe(5_000n);       // 0.01 cbBTC: the fixed size, not 1,000 units
    expect(refSize(B.tokens.cbBTC, 1_613n)).toBe(1_613n);           // smaller than the fixed size: the trade itself
    expect(refSize(B.tokens.USDC, 100_000_000n)).toBe(5_000_000n);
  });
  it('a tiny cbBTC trade is offered (impact too small to measure), not blocked', async () => {
    const q = await getQuote(fakeBase().read, order('swap 0.00001613 cbbtc to usdc'), OWNER);
    expect(q.ref).toMatchObject({ self: true });
    expect(impactBps(q)).toBe(0);
    expect(blockers(q, { capUsdc: 100, slippageBps: 50, price: { ok: true }, sim: { ok: true } })).toEqual([]);
    expect(Object.fromEntries(cardLines(q, buildPlan(q, OWNER, 50), 50))['Price impact']).toBe('too small to measure (this trade is only a few USD)');
  });
  it('a big trade still shows its impact and is blocked above 3%', async () => {
    const q = await getQuote(fakeBase({ balance: 10n ** 13n }).read, order('swap 500000 usdc to eth'), OWNER);
    expect(q.ref?.self).toBeFalsy();
    expect(q.ref?.amountIn).toBe(500_000_000n); // a thousandth: 500 USDC
    expect(impactBps(q)).toBeGreaterThan(400);
    expect(blockers(q, { capUsdc: 1e6, slippageBps: 50, price: { ok: true }, sim: { ok: true } }).some((x) => /above the 3% limit/.test(x))).toBe(true);
  });
  it('the test network has no reference quotes', async () => {
    let n = 0;
    const read: Reader = async (_c, calls) => { n += calls.filter((c) => c.method === 'eth_call').length; return calls.map(() => ({ error: 'no pool' })); };
    await expect(getQuote(read, { pay: 'USDC', receive: 'ETH', amount: '5', amountIn: 5_000_000n })).rejects.toThrow(/No Uniswap pool/);
    expect(n).toBe(4);
  });
});
