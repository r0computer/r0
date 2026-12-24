// SEC-swapsrc (review F6/S1, S2, S3): a lying r0 relay or node answers the quote, the reference quote, Chainlink's feeds
// and the simulation, all consistent with one bad price. Every relay-side check passes. The second check through the
// user's own wallet (EIP-1193, the wallet's node) must stop it before anything is signed. Also: the per-trade limit
// values what is paid from the feed, never the quote's output, and "Allow this order" covers only the value allowed.
import { describe, expect, it } from 'vitest';
import { encodeFunctionResult, parseAbi, decodeFunctionData, toEventSelector } from 'viem';
import { FEEDS, comparePrices, feedPrices } from '../src/lib/priceCheck.ts';
import { getQuote, buildPlan, simulatePlan, blockers, overLimit, usdcValue, allowCovers, allowedValue, UNVALUED, parseIntent, NETS, ROUTER_ABI, type Reader } from '../src/lib/swap.ts';
import { secondCheck, walletReader, FEED_AGREE_BPS } from '../src/lib/secondSource.ts';

const OWNER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const B = NETS.base;
const AGG = parseAbi(['function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)']);
const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
const MC = parseAbi(['function multicall(uint256,bytes[]) returns (bytes[])']);
const TRANSFER = toEventSelector('Transfer(address,address,uint256)');
const NOW = 1_800_000_000_000;
const pad = (a: string) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const symOf = (to: string) => Object.keys(FEEDS).find((k) => FEEDS[k].feed.toLowerCase() === to.toLowerCase());
const feedAns = (usd: number) => encodeFunctionResult({ abi: AGG, functionName: 'latestRoundData', result: [1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(NOW / 1000 - 60), 1n] });

/** A Base node where 1 ETH = `ethUsd` USDC in the pool, the feeds say `feed`, and the simulation agrees with the pool.
 *  `swapOut`: what eth_call of the router's swap returns (a wallet's node). */
function chain(ethUsd: number, feed: Record<string, number>, o: { allowance?: bigint; swapOut?: (amt: bigint) => bigint | 'revert' } = {}): Reader {
  const ethOut = (usdc: bigint) => (usdc * 10n ** 12n * 1000n) / BigInt(Math.round(ethUsd * 1000)); // USDC in -> wei out
  const usdcOut = (wei: bigint) => (wei * BigInt(Math.round(ethUsd * 1000))) / (10n ** 12n * 1000n);
  const outFor = (tin: string, amt: bigint) => ([B.tokens.USDC.address, NETS['base-sepolia'].tokens.USDC.address].some((x) => x.toLowerCase() === tin.toLowerCase()) ? ethOut(amt) : usdcOut(amt));
  return async (_c, calls) => calls.map((c) => {
    if (c.method === 'eth_gasPrice') return { result: '0x1' };
    if (c.method === 'eth_getBalance') return { result: '0x' + (10n ** 20n).toString(16) };
    if (c.method === 'eth_getCode') return { result: '0x' };
    const p0 = (c.params as any)[0];
    if (c.method === 'eth_simulateV1') {
      const cs = p0.blockStateCalls[0].calls, last = cs.at(-1);
      const inner = (decodeFunctionData({ abi: ROUTER_ABI, data: last.data }) as any).args[1][0];
      const ex = (decodeFunctionData({ abi: ROUTER_ABI, data: inner }) as any).args[0];
      const out = outFor(ex.tokenIn, ex.amountIn);
      const from = ex.tokenOut.toLowerCase() === B.tokens.ETH.address.toLowerCase() ? '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' : ex.tokenOut;
      // the gateway's relay hands back the calls of the one block (chainRead.ts)
      return { result: cs.map((_: unknown, i: number) => ({ status: '0x1', logs: i === cs.length - 1 ? [{ address: from, topics: [TRANSFER, pad(B.router), pad(OWNER)], data: '0x' + out.toString(16) }] : [] })) };
    }
    const { to, data } = p0;
    if ([B.quoter, NETS['base-sepolia'].quoter].some((x) => x.toLowerCase() === to.toLowerCase())) {
      const a = (decodeFunctionData({ abi: Q, data }) as any).args[0];
      return a.fee === 500 ? { result: encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [outFor(a.tokenIn, a.amountIn), 0n, 1, 90_000n] }) } : { error: 'execution reverted' };
    }
    const s = symOf(to);
    if (s) return feed[s] === undefined ? { error: 'execution reverted' } : { result: feedAns(feed[s]) };
    if (to.toLowerCase() === B.router.toLowerCase()) {
      const inner = (decodeFunctionData({ abi: ROUTER_ABI, data }) as any).args[1][0];
      const ex = (decodeFunctionData({ abi: ROUTER_ABI, data: inner }) as any).args[0];
      const v = o.swapOut ? o.swapOut(ex.amountIn) : outFor(ex.tokenIn, ex.amountIn);
      if (v === 'revert') return { error: 'execution reverted: Too little received' };
      return { result: encodeFunctionResult({ abi: MC, functionName: 'multicall', result: [pad('0x' + v.toString(16)) as `0x${string}`] } as any) };
    }
    const d = decodeFunctionData({ abi: ERC20, data }) as any;
    return { result: encodeFunctionResult({ abi: ERC20, functionName: d.functionName, result: d.functionName === 'allowance' ? (o.allowance ?? 0n) : 10n ** 12n } as any) };
  });
}
const intent = (t: string) => (parseIntent(t, 'base') as any).intent;

/** The relay-side pipeline the card runs today: quote, price check, plan, simulation, blockers. */
async function relaySide(relay: Reader, text: string) {
  const q = await getQuote(relay, intent(text), OWNER);
  const relayUsd = await feedPrices(relay, [q.intent.pay, q.intent.receive], NOW);
  const pc = comparePrices(q, relayUsd, { pay: B.tokens[q.intent.pay].decimals, receive: B.tokens[q.intent.receive].decimals });
  const plan = buildPlan(q, OWNER, 50);
  const sim = await simulatePlan(relay, q, plan, OWNER);
  return { q, plan, relayUsd, pc, sim };
}

describe('SEC-swapsrc S1: a relay that lies consistently is caught by the wallet\'s own node', () => {
  it('the attack: relay pool, feed and simulation all at 600 USD/ETH pass every relay-side check; the wallet (3000) stops it', async () => {
    const relay = chain(600, { ETH: 600, USDC: 1 }), wallet = chain(3000, { ETH: 3000, USDC: 1 });
    const { q, plan, relayUsd, pc, sim } = await relaySide(relay, 'swap 1 ETH to USDC');
    expect(pc.ok).toBe(true); expect(sim.ok).toBe(true);
    expect(plan.minOut).toBe(597_000_000n); // about a fifth of the market
    expect(blockers(q, { slippageBps: 50, ageMs: 0, capOk: true, price: { ok: true }, sim: { ok: true } })).toEqual([]); // today: nothing stops it
    const second = await secondCheck(wallet, { q, plan, owner: OWNER, slippageBps: 50, relayUsd, now: NOW });
    expect(second.ok).toBe(false);
    expect(second.text).toMatch(/r0's relay says 1 ETH is about 600\.00 USD, your wallet's connection says 3000\.0 USD .*one of them is wrong\. The trade is stopped and nothing was sent/);
    const b = blockers(q, { slippageBps: 50, ageMs: 0, capOk: true, price: { ok: true }, sim: { ok: true }, needSecond: true, second });
    expect(b).toEqual([second.text]);
  });
  it('a relay that lies about the pool only (honest feeds) is still caught against the wallet\'s prices', async () => {
    const relay = chain(600, { ETH: 3000, USDC: 1 }), wallet = chain(3000, { ETH: 3000, USDC: 1 });
    const { q, plan, relayUsd } = await relaySide(relay, 'swap 1 ETH to USDC');
    const s = await secondCheck(wallet, { q, plan, owner: OWNER, slippageBps: 50, relayUsd, now: NOW });
    expect(s.ok).toBe(false); expect(s.text).toMatch(/this pool prices 1 ETH at about 600 USD, 80\.0% away from 3,000 USD/);
  });
  it('the floor: a trade far below the wallet\'s prices is stopped even if the reference quote looked fine', async () => {
    const relay = chain(3000, { ETH: 3000, USDC: 1 }), wallet = chain(3000, { ETH: 3000, USDC: 1 });
    const { q, relayUsd } = await relaySide(relay, 'swap 1 ETH to USDC');
    const bad = { ...q, amountOut: q.amountOut / 2n }; // the trade's own quote halved; ref untouched
    const s = await secondCheck(wallet, { q: bad, plan: buildPlan(bad, OWNER, 50), owner: OWNER, slippageBps: 50, relayUsd, now: NOW });
    expect(s.ok).toBe(false); expect(s.text).toMatch(/the least this trade can give you \(1492\.5 USDC, about 1492\.50 USD\) is 50\.3% below .*more than the 6\.5% allowed/);
  });
  it('honest relay and wallet: passes, and the swap itself ran through the wallet when no approval is needed', async () => {
    const relay = chain(3000, { ETH: 3000, USDC: 1 }), wallet = chain(3000, { ETH: 3000, USDC: 1 });
    const r = await relaySide(relay, 'swap 1 ETH to USDC');
    const s = await secondCheck(wallet, { ...r, owner: OWNER, slippageBps: 50, now: NOW });
    expect(s).toEqual({ ok: true, usd: { ETH: 3000, USDC: 1 }, sim: 'ok' });
    // USDC paid with an approval first: the wallet cannot run the swap alone; the price checks still run
    const u = await relaySide(relay, 'buy 100 USDC of ETH');
    expect(u.plan.txs).toHaveLength(2);
    expect((await secondCheck(wallet, { ...u, owner: OWNER, slippageBps: 50, now: NOW })).sim).toBe('skipped');
  });
  it('the wallet\'s node says the swap gives less than the minimum, or reverts: stopped', async () => {
    const relay = chain(3000, { ETH: 3000, USDC: 1 });
    const r = await relaySide(relay, 'swap 1 ETH to USDC');
    const less = await secondCheck(chain(3000, { ETH: 3000, USDC: 1 }, { swapOut: () => 1_000_000n }), { ...r, owner: OWNER, slippageBps: 50, now: NOW });
    expect(less.ok).toBe(false); expect(less.text).toMatch(/gives 1 USDC, less than the minimum 2985/);
    const rev = await secondCheck(chain(3000, { ETH: 3000, USDC: 1 }, { swapOut: () => 'revert' }), { ...r, owner: OWNER, slippageBps: 50, now: NOW });
    expect(rev.ok).toBe(false); expect(rev.text).toMatch(/would fail \(execution reverted: Too little received\)/);
  });
  it('no fresh price from the wallet, no relay price to compare, small honest drift', async () => {
    const relay = chain(3000, { ETH: 3000, USDC: 1 });
    const r = await relaySide(relay, 'swap 1 ETH to USDC');
    expect((await secondCheck(chain(3000, { USDC: 1 }), { ...r, owner: OWNER, slippageBps: 50, now: NOW })).text).toMatch(/gave no fresh Chainlink price for ETH/);
    expect((await secondCheck(chain(3000, { ETH: 3000, USDC: 1 }), { ...r, relayUsd: undefined, owner: OWNER, slippageBps: 50, now: NOW })).text).toMatch(/relay gave no price for ETH/);
    // one feed update apart (0.5%) is fine
    expect(FEED_AGREE_BPS).toBe(100);
    expect((await secondCheck(chain(3000, { ETH: 3015, USDC: 1 }), { ...r, owner: OWNER, slippageBps: 50, now: NOW })).ok).toBe(true);
  });
  it('signing on Base needs the second check: missing means stopped; the test network does not ask for it', async () => {
    const r = await relaySide(chain(3000, { ETH: 3000, USDC: 1 }), 'swap 1 ETH to USDC');
    expect(blockers(r.q, { slippageBps: 50, ageMs: 0, capOk: true, price: { ok: true }, sim: { ok: true }, needSecond: true })).toEqual(["Checking the price through your wallet's own connection to Base."]);
    const t = await getQuote(chain(3000, { ETH: 3000, USDC: 1 }), (parseIntent('swap 1 ETH to USDC') as any).intent, OWNER);
    expect((await secondCheck(chain(1, {}), { q: t, plan: buildPlan(t, OWNER, 50), owner: OWNER, slippageBps: 50, relayUsd: {} })).ok).toBe(true);
  });
  it('walletReader: answers only when the wallet is on Base; errors become answers, not throws', async () => {
    const calls: string[] = [];
    let cid = '0x14a34';
    const eth = { request: async ({ method }: { method: string }) => { calls.push(method); if (method === 'eth_chainId') return cid; if (method === 'eth_call') throw new Error('execution reverted'); return '0x1'; } };
    await expect(walletReader(eth)('base', [{ method: 'eth_call', params: [] }])).rejects.toThrow(/not on Base/);
    await expect(walletReader(eth)('base-sepolia', [])).rejects.toThrow(/Base only/);
    cid = '0x2105';
    expect(await walletReader(eth)('base', [{ method: 'eth_call', params: [] }, { method: 'eth_blockNumber', params: [] }])).toEqual([{ error: 'execution reverted' }, { result: '0x1' }]);
    // a wallet on the wrong network makes the check stop, with the reason
    cid = '0x1';
    const r = await relaySide(chain(3000, { ETH: 3000, USDC: 1 }), 'swap 1 ETH to USDC');
    expect((await secondCheck(walletReader(eth), { ...r, owner: OWNER, slippageBps: 50, now: NOW })).text).toMatch(/could not read Base \(your wallet is not on Base\)/);
  });
});

describe('SEC-swapsrc S2: the per-trade limit values what is paid, from the feed', () => {
  it('"sell 10 eth" with a lying quote of 200 USDC is still about 30,000 USDC', () => {
    const q: any = { intent: intent('swap 10 ETH to USDC'), fee: 500, amountOut: 200_000_000n, gasUnits: 1n, at: '' };
    expect(overLimit(q, 250, 50)).toBeUndefined(); // without prices: the quote (the old way, display only)
    expect(overLimit(q, 250, 50, { ETH: 3000, USDC: 1 })).toMatch(/about 30000\.00 USDC, above your per-trade limit of 250 USDC/);
    expect(usdcValue(q, 50, { ETH: 3000, USDC: 1 })).toBe(30_000_000_000n);
    // a USDC that slipped to 0.99 makes the same ETH worth a little more USDC
    expect(usdcValue(q, 50, { ETH: 2970, USDC: 0.99 })).toBe(30_000_000_000n);
  });
  it('neither side USDC is valued too when the feed is known (AERO -> cbBTC)', () => {
    const q: any = { intent: intent('swap 500 AERO to cbBTC'), fee: 500, amountOut: 1n, gasUnits: 1n, at: '' };
    expect(overLimit(q, 250, 50)).toMatch(/Neither side/);
    expect(overLimit(q, 250, 50, { AERO: 0.8, cbBTC: 90000, USDC: 1 })).toMatch(/about 400\.00 USDC/); // 500 AERO at 0.8 USD
    expect(overLimit(q, 500, 50, { AERO: 0.8, cbBTC: 90000, USDC: 1 })).toBeUndefined();
  });
  it('USDC paid counts as is; the test network keeps the quote', async () => {
    const q: any = { intent: intent('buy 100 USDC of ETH'), fee: 500, amountOut: 1n, gasUnits: 1n, at: '' };
    expect(usdcValue(q, 50, { ETH: 3000, USDC: 1 })).toBe(100_000_000n);
    const t: any = { intent: (parseIntent('swap 1 ETH to USDC') as any).intent, fee: 500, amountOut: 5n, gasUnits: 1n, at: '' };
    expect(usdcValue(t, 50, { ETH: 3000, USDC: 1 })).toBe(5n);
  });
});

describe('SEC-swapsrc S3: "Allow this order" covers the value that was allowed, not a later higher quote', () => {
  it('allowed at 300 USDC; a re-quote at 400 asks again; within 1% (relay vs wallet prices) still covered', () => {
    const mk = (amt: string): any => ({ intent: intent(`buy ${amt} USDC of ETH`), fee: 500, amountOut: 1n, gasUnits: 1n, at: '' });
    const allowed = allowedValue(mk('300'), 0);
    expect(allowed).toBe(300);
    expect(allowCovers(allowed, mk('300'), 0)).toBe(true);
    expect(allowCovers(allowed, mk('302'), 0)).toBe(true);
    expect(allowCovers(allowed, mk('400'), 0)).toBe(false);
    expect(allowCovers(undefined, mk('300'), 0)).toBe(false);
    // an unvalued order allowed does not cover a valued one, and the other way round
    const un: any = { intent: intent('swap 500 AERO to cbBTC'), fee: 500, amountOut: 1n, gasUnits: 1n, at: '' };
    expect(allowedValue(un, 0)).toBe(UNVALUED);
    expect(allowCovers(UNVALUED, un, 0)).toBe(true);
    expect(allowCovers(UNVALUED, mk('300'), 0)).toBe(false);
    expect(allowCovers(1e9, un, 0)).toBe(false);
  });
});

describe('SEC-swapsrc S4/S6: dictated text is marked, the builder code is off by default', () => {
  it('source checks', async () => {
    const fs = await import('node:fs');
    const app = fs.readFileSync(new URL('../src/ui/App.tsx', import.meta.url), 'utf8');
    expect(app).toMatch(/useVoice\(\(text\) => \{[^\n]*setUntyped\(true\)/);
    const swap = fs.readFileSync(new URL('../src/ui/Swap.tsx', import.meta.url), 'utf8');
    expect(swap).toMatch(/const \[builder, setBuilder\] = useState\(false\)/);
  });
});
