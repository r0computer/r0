// W7: swap from chat on Base Sepolia. The amount comes from the user's words; quotes through the relay reader;
// exact approvals only; the user's cap, slippage and network checks block the sign button.
import { describe, it, expect } from 'vitest';
import { decodeFunctionData, encodeFunctionData, encodeFunctionResult, parseAbi, parseUnits, maxUint256 } from 'viem';
import { parseIntent, getQuote, buildPlan, blockers, overLimit, feeShort, feeTight, DEFAULT_CAP_USDC, cardLines, usdcValue, UNI, TOKENS, ROUTER_ABI, type Reader } from '../src/lib/swap.ts';
import { parseInput, sortedFlags } from '../src/lib/txExplain.ts';

const OWNER = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);

/** Fake Base Sepolia: 1 USDC = 0.0004 ETH at the 0.05% pool (best), worse at 0.3%; no pool at 0.01% and 1%. */
function fakeChain(o: { allowance?: bigint; balance?: bigint } = {}) {
  const seen: any[] = [];
  const read: Reader = async (chain, calls) => {
    seen.push({ chain, calls });
    return calls.map((c) => {
      if (c.method === 'eth_gasPrice') return { result: '0x' + (1_000_000n).toString(16) };
      if (c.method === 'eth_getBalance') return { result: '0x' + (o.balance ?? 10n ** 18n).toString(16) };
      const { to, data } = (c.params as any)[0];
      if (to === UNI.quoter) {
        const d = decodeFunctionData({ abi: Q, data }) as any;
        const p = d.args[0];
        if (p.fee !== 500 && p.fee !== 3000) return { error: 'execution reverted' };
        const rate = p.fee === 500 ? 1n : 2n; // 0.3% pool gives half
        const out = p.tokenIn === TOKENS.USDC.address ? (p.amountIn * 4n * 10n ** 8n) / rate : (p.amountIn * 2500n) / 10n ** 12n / rate;
        return { result: encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [out, 0n, 1, 90_000n] }) };
      }
      const d = decodeFunctionData({ abi: ERC20, data }) as any;
      if (d.functionName === 'allowance') return { result: encodeFunctionResult({ abi: ERC20, functionName: 'allowance', result: o.allowance ?? 0n }) };
      return { result: encodeFunctionResult({ abi: ERC20, functionName: 'balanceOf', result: o.balance ?? 1_000n * 10n ** 6n }) };
    });
  };
  return { read, seen };
}

describe('W7 intent from the user\'s words', () => {
  it('reads the amount and tokens the user wrote', () => {
    expect(parseIntent('buy 100 USDC of ETH')).toEqual({ intent: { pay: 'USDC', receive: 'ETH', amount: '100', amountIn: 100_000_000n } });
    expect(parseIntent('Buy ETH with 2.5 usdc.')).toMatchObject({ intent: { pay: 'USDC', receive: 'ETH', amountIn: 2_500_000n } });
    expect(parseIntent('swap 0.01 ETH to USDC')).toMatchObject({ intent: { pay: 'ETH', receive: 'USDC', amountIn: 10n ** 16n } });
    expect(parseIntent('sell 0,5 eth for usdc')).toMatchObject({ intent: { pay: 'ETH', amountIn: 5n * 10n ** 17n } });
  });
  it('is not a swap: questions, and amounts not written as numbers', () => {
    for (const t of ['what is ETH?', 'should I buy ETH?', 'buy all my USDC of ETH', 'swap half ETH to USDC', 'buy max ETH', 'Explain this wallet']) expect(parseIntent(t), t).toBeUndefined();
  });
  it('refuses other tokens, the same token, zero, too many decimals and amounts out', () => {
    expect(parseIntent('buy 100 USDC of PEPE')).toMatchObject({ error: expect.stringMatching(/Only ETH and USDC/) });
    expect(parseIntent('swap 1 USDC.e to ETH')).toBeUndefined();
    expect(parseIntent('swap 5 USDC to USDC')).toMatchObject({ error: expect.stringMatching(/different/) });
    expect(parseIntent('swap 0 ETH to USDC')).toMatchObject({ error: expect.stringMatching(/more than zero/) });
    expect(parseIntent('swap 1.1234567 USDC to ETH')).toMatchObject({ error: expect.stringMatching(/6 decimals/) });
    expect(parseIntent('swap 1,000 USDC to ETH')).toMatchObject({ error: expect.stringMatching(/can mean 1000 or 1\.000/) }); // was read as 1 USDC
    expect(parseIntent('swap 0,125 ETH to USDC')).toMatchObject({ intent: { amountIn: 125n * 10n ** 15n } });
    expect(parseIntent('buy 0.1 ETH with USDC')).toMatchObject({ error: expect.stringMatching(/how much you pay/) });
  });
});

describe('W7 quote and plan', () => {
  it('picks the best pool on Base Sepolia, with gas price; allowance and balance in a separate request (W-trade-easy 8)', async () => {
    const { read, seen } = fakeChain();
    const q = await getQuote(read, (parseIntent('buy 100 USDC of ETH') as any).intent, OWNER);
    expect(seen).toHaveLength(2);
    expect(seen.map((x: any) => x.chain)).toEqual(['base-sepolia', 'base-sepolia']);
    const has = (x: any) => JSON.stringify(x.calls).toLowerCase().includes(OWNER.slice(2).toLowerCase());
    const quotes = seen.find((x: any) => x.calls.some((c: any) => c.method === 'eth_gasPrice'));
    const mine = seen.find((x: any) => x !== quotes);
    expect(has(quotes)).toBe(false); // the order's request never holds the address
    // and the address request holds no order (SWAP-phone: plus the owner's ETH for the fee, which names no order)
    expect(mine.calls.every((c: any) => c.params[0]?.to === TOKENS.USDC.address || (c.method === 'eth_getBalance' && c.params[0] === OWNER))).toBe(true);
    expect(has(mine)).toBe(true);
    expect(q.fee).toBe(500);
    expect(q.amountOut).toBe(4n * 10n ** 16n); // 0.04 ETH
    expect(q.allowance).toBe(0n);
    expect(q.balance).toBe(1_000_000_000n);
    expect(usdcValue(q)).toBe(100_000_000n);
  });

  it('USDC -> ETH: exact approval first, then a swap to the router and an unwrap to the user; slippage applied', async () => {
    const q = await getQuote(fakeChain().read, (parseIntent('buy 100 USDC of ETH') as any).intent, OWNER);
    const plan = buildPlan(q, OWNER, 50, 1_800_000_000);
    expect(plan.txs).toHaveLength(2);
    const ap = decodeFunctionData({ abi: ERC20, data: plan.txs[0].data }) as any;
    expect(plan.txs[0].to).toBe(TOKENS.USDC.address);
    expect(ap.functionName).toBe('approve');
    expect(ap.args).toEqual([UNI.router, 100_000_000n]); // exactly the amount, never unlimited
    expect(ap.args[1]).not.toBe(maxUint256);
    expect(plan.minOut).toBe((4n * 10n ** 16n * 9950n) / 10000n);
    const mc = decodeFunctionData({ abi: ROUTER_ABI, data: plan.txs[1].data }) as any;
    expect(mc.functionName).toBe('multicall');
    expect(mc.args[0]).toBe(1_800_000_000n + 1200n);
    const [swap, unwrap] = mc.args[1].map((d: `0x${string}`) => decodeFunctionData({ abi: ROUTER_ABI, data: d }) as any);
    expect(swap.args[0]).toMatchObject({ tokenIn: TOKENS.USDC.address, tokenOut: TOKENS.ETH.address, fee: 500, recipient: '0x0000000000000000000000000000000000000002', amountIn: 100_000_000n, amountOutMinimum: plan.minOut });
    expect(unwrap.args).toEqual([plan.minOut, OWNER]);
    expect(plan.txs[1].value).toBe(0n);
  });

  it('no approval when the allowance already covers it; ETH -> USDC pays with value and sends USDC to the user', async () => {
    const q = await getQuote(fakeChain({ allowance: 10n ** 12n }).read, (parseIntent('buy 100 USDC of ETH') as any).intent, OWNER);
    expect(buildPlan(q, OWNER, 50).txs).toHaveLength(1);
    const e = await getQuote(fakeChain().read, (parseIntent('swap 0.01 ETH to USDC') as any).intent, OWNER);
    const plan = buildPlan(e, OWNER, 100);
    expect(plan.txs).toHaveLength(1);
    expect(plan.txs[0].value).toBe(10n ** 16n);
    const mc = decodeFunctionData({ abi: ROUTER_ABI, data: plan.txs[0].data }) as any;
    expect(mc.args[1]).toHaveLength(1);
    expect((decodeFunctionData({ abi: ROUTER_ABI, data: mc.args[1][0] }) as any).args[0].recipient).toBe(OWNER);
    expect(usdcValue(e)).toBe(e.amountOut);
  });

  it('limits: default cap, asked once above it, slippage bounded, balance, network, stale quote', async () => {
    const q = await getQuote(fakeChain({ balance: 50_000_000n }).read, (parseIntent('buy 100 USDC of ETH') as any).intent, OWNER);
    expect(blockers(q, { slippageBps: 50 }).join(' ')).not.toMatch(/limit/); // 100 USDC is within the default 250
    const big = await getQuote(fakeChain().read, (parseIntent('buy 300 USDC of ETH') as any).intent, OWNER);
    expect(overLimit(big, undefined, 50)).toMatch(/about 300\.00 USDC, above your per-trade limit of 250 USDC/);
    expect(blockers(big, { slippageBps: 50 })).toContain(overLimit(big, undefined, 50));
    expect(blockers(big, { slippageBps: 50, capOk: true })).toEqual([]); // allowed for this one order on the card
    expect(overLimit(big, 500, 50)).toBeUndefined();
    expect(DEFAULT_CAP_USDC).toBe(250);
    const b = blockers(q, { capUsdc: 20, slippageBps: 50, walletChainId: 8453, ageMs: 90_000 });
    expect(b.join(' ')).toMatch(/above your per-trade limit of 20 USDC/);
    expect(b.join(' ')).toMatch(/less than 100/);
    expect(b.join(' ')).toMatch(/not on Base Sepolia/);
    expect(b.join(' ')).toMatch(/more than a minute old/);
    expect(() => buildPlan(q, OWNER, 301)).toThrow(/Slippage/);
    expect(() => buildPlan(q, OWNER, 0)).toThrow(/Slippage/);
    const ok = await getQuote(fakeChain().read, (parseIntent('buy 10 USDC of ETH') as any).intent, OWNER);
    expect(blockers(ok, { capUsdc: 20, slippageBps: 50, walletChainId: 84532, ageMs: 1000 })).toEqual([]);
  });

  it('card lines say pay, receive, price, slippage, fees and route; the W2 decoder reads the swap and flags nothing dangerous', async () => {
    const q = await getQuote(fakeChain().read, (parseIntent('buy 100 USDC of ETH') as any).intent, OWNER);
    const plan = buildPlan(q, OWNER, 50);
    const lines = Object.fromEntries(cardLines(q, plan, 50));
    expect(lines['You pay']).toBe('100 USDC');
    expect(lines['You receive (quoted)']).toBe('0.04 ETH');
    expect(lines['Price']).toMatch(/^1 ETH = 2500\.00 USDC/);
    expect(lines['Pool fee']).toBe('0.05% (Uniswap v3)');
    expect(lines['Network']).toMatch(/Base Sepolia/);
    const swap = parseInput(JSON.stringify({ to: plan.txs[1].to, data: plan.txs[1].data, value: '0x0', chainId: 84532 }));
    expect(swap.steps.map((s) => s.fn)).toEqual(['multicall (several calls in one)', 'exactInputSingle (Uniswap v3 swap)', 'unwrapWETH9 (turn WETH into ETH)']);
    expect(sortedFlags(swap).filter((f) => f.level === 'danger')).toEqual([]);
    const approve = parseInput(JSON.stringify({ to: plan.txs[0].to, data: plan.txs[0].data, chainId: 84532 }));
    expect(approve.steps[0].args).toContainEqual(['amount', '100 USDC']);
    expect(sortedFlags(approve).some((f) => /Unlimited/.test(f.text))).toBe(false);
  });
});

describe('W2 flags a swap that accepts any price', () => {
  it('amountOutMinimum 0 is a caution', () => {
    const data = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'exactInputSingle', args: [{ tokenIn: TOKENS.USDC.address, tokenOut: TOKENS.ETH.address, fee: 500, recipient: OWNER, amountIn: parseUnits('1', 6), amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }] });
    const e = parseInput(JSON.stringify({ to: UNI.router, data, chainId: 84532 }));
    expect(sortedFlags(e).some((f) => /minimum amount out is 0/.test(f.text))).toBe(true);
  });
});

describe('W-trade: Base mainnet list (off until TRADE GO)', () => {
  it('parses only listed tokens on Base, keeps the network in the intent', async () => {
    const { parseIntent: p, NETS: N } = await import('../src/lib/swap.ts');
    const r = p('swap 5 usdc to aero', 'base') as any;
    expect(r.intent).toMatchObject({ pay: 'USDC', receive: 'AERO', amountIn: 5_000_000n, net: 'base' });
    expect((p('swap 0.5 cbbtc to usdc', 'base') as any).intent.amountIn).toBe(50_000_000n);
    expect((p('swap 5 USDC to PEPE', 'base') as any).error).toMatch(/Only ETH, USDC, cbBTC, cbETH and AERO on Base/);
    // The testnet stays ETH and USDC only, and has no network field (W7 callers unchanged)
    expect((p('swap 5 USDC to AERO') as any).error).toMatch(/Only ETH and USDC on Base Sepolia/);
    expect((p('swap 5 USDC to ETH') as any).intent.net).toBeUndefined();
    expect(N.base.chainId).toBe(8453);
  });
  it('refuses look-alike tokens: only exact symbols on the list, never by name', async () => {
    const { parseIntent: p } = await import('../src/lib/swap.ts');
    for (const t of ['swap 5 USDC to AER0', 'swap 5 USDC to USDbC', 'swap 5 USDC to WETH', 'swap 5 USDC to cbBTC2', 'swap 5 USDC to AEROO'])
      expect((p(t, 'base') as any)?.error, t).toMatch(/Other tokens are refused/);
    // A Cyrillic letter is not read as a swap at all (no chip, nothing to quote)
    expect(p('swap 5 USDC to \u0410ERO', 'base')).toBeUndefined();
    expect(p('swap 5 \u0055SDC to AERO', 'base')).toBeTruthy(); // plain ASCII U, written as an escape
    // Amounts are only numbers the user wrote
    for (const t of ['swap all USDC to ETH', 'swap max USDC to ETH', 'swap half USDC to ETH']) expect(p(t, 'base'), t).toBeUndefined();
  });
  it('card and limits follow the network', async () => {
    const { parseIntent: p, buildPlan, cardLines, blockers } = await import('../src/lib/swap.ts');
    const intent = (p('swap 5 USDC to AERO', 'base') as any).intent;
    const q: any = { intent, fee: 500, amountOut: 13n * 10n ** 18n, gasUnits: 150_000n, gasPrice: 10_000_000n, allowance: 0n, balance: 10_000_000n, at: '', ref: { amountIn: 5_000n, amountOut: 13n * 10n ** 15n } };
    const plan = buildPlan(q, '0x' + '12'.repeat(20), 50);
    expect(plan.txs.map((t) => t.to.toLowerCase())).toEqual(['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', '0x2626664c2603336e57b271c5c0b26f421741e481']);
    const card = Object.fromEntries(cardLines(q, plan, 50));
    expect(card.Price).toBe('1 AERO = 0.38 USDC (this pool, quoted now)');
    expect(card.Network).toBe('Base');
    expect(card['Network fee (estimate)']).not.toContain('test');
    expect(blockers(q, { capUsdc: 10, slippageBps: 50, price: { ok: true }, walletChainId: 84532, sim: { ok: true } })).toEqual(['Your wallet is not on Base; switch it first.']);
    // Mainnet rules: no simulation yet, a failed one, an old quote, impact above 3%, a delegated account
    expect(blockers(q, { capUsdc: 10, slippageBps: 50, price: { ok: true } })).toEqual(['Simulating the trade first.']);
    expect(blockers(q, { capUsdc: 10, slippageBps: 50, price: { ok: true }, sim: { ok: false, why: 'x' } })[0]).toMatch(/would not work: x/);
    expect(blockers(q, { capUsdc: 10, slippageBps: 50, price: { ok: true }, sim: { ok: true }, ageMs: 31_000 })).toEqual(['The quote is more than 30 seconds old; get a new one.']);
    expect(blockers({ ...q, amountOut: 12n * 10n ** 18n }, { capUsdc: 10, slippageBps: 50, price: { ok: true }, sim: { ok: true } })[0]).toMatch(/about 7\.7%, above the 3% limit/);
    expect(blockers({ ...q, ownerDelegate: '0x' + 'dd'.repeat(20) }, { capUsdc: 10, slippageBps: 50, price: { ok: true }, sim: { ok: true } })[0]).toMatch(/delegated its code/);
    expect(blockers({ ...q, ownerDelegate: '0x' + 'dd'.repeat(20) }, { capUsdc: 10, slippageBps: 50, price: { ok: true }, sim: { ok: true }, delegateOk: true })).toEqual([]);
    expect(blockers({ ...q, ref: undefined }, { capUsdc: 10, slippageBps: 50, price: { ok: true }, sim: { ok: true } })[0]).toMatch(/price impact could not be measured/);
    // The builder code goes on the swap only, only on mainnet, only when asked
    const withCode = buildPlan(q, '0x' + '12'.repeat(20), 50, 1_000, true);
    expect(withCode.txs[1].data.endsWith('62635f39326138357078720b0080218021802180218021802180218021')).toBe(true);
    expect(withCode.txs[0].data.endsWith('80218021802180218021')).toBe(false);
    expect(buildPlan(q, '0x' + '12'.repeat(20), 50, 1_000).txs[1].data.endsWith('80218021802180218021')).toBe(false);
    const aeroToCb = { ...q, intent: (p('swap 5 AERO to cbBTC', 'base') as any).intent };
    expect(blockers(aeroToCb, { capUsdc: 10, slippageBps: 50, price: { ok: true } })).toContain('Neither side of this order is USDC, so r0 cannot compare it with your per-trade limit.');
    expect(blockers(aeroToCb, { capUsdc: 10, capOk: true, slippageBps: 50, price: { ok: true } }).join(' ')).not.toMatch(/per-trade limit/);
  });
});

describe('SWAP-phone: ETH for the network fee', () => {
  // gas price 1,000,000 wei x (90,000 swap + 50,000 approval) = 1.4e11 wei for USDC -> ETH with an approval
  it('stops before the wallet is asked when the ETH cannot pay the fee; a note when it is tight; quiet when ample', async () => {
    const q = await getQuote(fakeChain().read, (parseIntent('buy 100 USDC of ETH') as any).intent, OWNER);
    expect(q.ethBalance).toBe(10n ** 18n);
    expect(feeShort(q)).toBeUndefined(); expect(feeTight(q)).toBeUndefined();
    const poor = { ...q, ethBalance: 10n ** 11n };
    expect(feeShort(poor)).toMatch(/^Your wallet has 0\.0000001 test ETH on Base Sepolia \(test network\), too little for the network fee of about 0\.00000014 test ETH\. .*Nothing was sent\.$/);
    expect(blockers(poor, { slippageBps: 50, feeCheck: true }).join(' ')).toMatch(/too little for the network fee/);
    expect(blockers(q, { slippageBps: 50, feeCheck: true }).join(' ')).not.toMatch(/network fee/);
    // a wallet that may pay the fee another way (smart account) is never stopped for it
    expect(blockers(poor, { slippageBps: 50 }).join(' ')).not.toMatch(/network fee/);
    const tight = { ...q, ethBalance: 2n * 14n * 10n ** 10n };
    expect(feeShort(tight)).toBeUndefined();
    expect(feeTight(tight)).toMatch(/Little test ETH is left for the network fee/);
    // an allowance already in place: no approval in the fee
    expect(feeShort({ ...q, allowance: 10n ** 9n, ethBalance: 10n ** 11n })).toBeUndefined();
    // unknown ETH balance or gas price: never a stop
    expect(feeShort({ ...q, ethBalance: undefined })).toBeUndefined();
    expect(feeShort({ ...q, gasPrice: undefined, ethBalance: 0n })).toBeUndefined();
  });
  it('ETH paid: the order plus the fee must fit; the plain balance line covers an order above the balance', async () => {
    const q = await getQuote(fakeChain({ balance: 10n ** 17n }).read, (parseIntent('swap 0.1 ETH to USDC') as any).intent, OWNER);
    expect(q.ethBalance).toBe(10n ** 17n);
    expect(feeShort(q)).toMatch(/after 0\.1 ETH for this order, too little is left for the network fee/);
    expect(feeShort({ ...q, ethBalance: 10n ** 16n })).toBeUndefined(); // the "Your wallet has … less than" line says it
    expect(feeShort({ ...q, ethBalance: 2n * 10n ** 17n })).toBeUndefined();
  });
});
