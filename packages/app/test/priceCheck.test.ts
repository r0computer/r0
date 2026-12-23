// W-trade-easy (7): the pool's price against Chainlink's feeds on Base. Stale, missing or negative answers never count
// as a price; a gap above 3% is a note on the test network and stops Buy on Base mainnet.
import { describe, expect, it } from 'vitest';
import { encodeFunctionResult, parseAbi } from 'viem';
import { feedPrices, comparePrices, gapText, FEEDS, MAX_GAP_BPS } from '../src/lib/priceCheck.ts';
import { blockers, type Quote, type Reader } from '../src/lib/swap.ts';

const AGG = parseAbi(['function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)']);
const NOW = 1_800_000_000_000;
const round = (usd: number, ageS: number) => ({ result: encodeFunctionResult({ abi: AGG, functionName: 'latestRoundData', result: [1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(NOW / 1000 - ageS), 1n] }) });

function feeds(prices: Record<string, { usd: number; age?: number } | 'error'>) {
  const seen: { chain: string; body: string }[] = [];
  const read: Reader = async (chain, calls) => {
    seen.push({ chain, body: JSON.stringify(calls) });
    return calls.map((c) => {
      const to = String((c.params as any)[0].to).toLowerCase();
      const sym = Object.keys(FEEDS).find((k) => FEEDS[k].feed.toLowerCase() === to)!;
      const p = prices[sym];
      return !p || p === 'error' ? { error: 'execution reverted' } : round(p.usd, p.age ?? 60);
    });
  };
  return { read, seen };
}
// 100 USDC -> 0.05 ETH: the pool says 1 ETH = 2000 USD
const q = (o: Partial<Quote> = {}): Quote => ({ intent: { pay: 'USDC', receive: 'ETH', amount: '100', amountIn: 100_000_000n, net: 'base' }, fee: 500, amountOut: 5n * 10n ** 16n, gasUnits: 1n, at: 'x', ...o });
const DEC = { pay: 6, receive: 18 };

describe('W-trade-easy price check', () => {
  it('reads the feeds in one request on Base mainnet, with no address in it', async () => {
    const { read, seen } = feeds({ ETH: { usd: 2000 }, USDC: { usd: 1 } });
    expect(await feedPrices(read, ['USDC', 'ETH'], NOW)).toEqual({ USDC: 1, ETH: 2000 });
    expect(seen).toHaveLength(1);
    expect(seen[0].chain).toBe('base');
    expect(seen[0].body).not.toMatch(/0x[0-9a-f]{40}"\s*,\s*"latest".*from/i);
    expect(JSON.parse(seen[0].body).every((c: any) => Object.keys(c.params[0]).sort().join() === 'data,to')).toBe(true);
  });

  it('leaves out stale, failed, negative and future answers', async () => {
    const r = feeds({ ETH: { usd: 2000, age: 3_601 }, USDC: { usd: 1, age: 89_000 }, cbBTC: 'error', AERO: { usd: -1 }, cbETH: { usd: 2100, age: -1000 } });
    expect(await feedPrices(r.read, ['ETH', 'USDC', 'cbBTC', 'AERO', 'cbETH', 'PEPE'], NOW)).toEqual({ USDC: 1 });
    expect(await feedPrices(r.read, ['PEPE'], NOW)).toEqual({});
  });

  it('within 3%: ok; the pool and feed prices are said in USD for the token that is not USDC', () => {
    const c = comparePrices(q(), { USDC: 1, ETH: 2040 }, DEC);
    expect(c).toMatchObject({ ok: true, sym: 'ETH', pool: 2000, feed: 2040 });
    expect(c.gapBps).toBe(196);
    expect(gapText(c, false)).toBeUndefined();
  });

  it('far apart: a note on the test network, a stop on Base mainnet', () => {
    const c = comparePrices(q(), { USDC: 1, ETH: 1500 }, DEC);
    expect(c.ok).toBe(false);
    expect(c.gapBps).toBeGreaterThan(MAX_GAP_BPS);
    expect(c).toMatchObject({ why: "this pool prices 1 ETH at about 2,000 USD, 33.3% away from 1,500 USD on Chainlink's ETH / USD feed" });
    expect(gapText(c, true)).toMatch(/Test tokens have no value, so this does not matter here; on Base mainnet this trade would be stopped\./);
    expect(gapText(c, false)).toMatch(/^Price check: this pool prices 1 ETH .* The trade is stopped/);
    // selling ETH: the pool gives 1600 USDC for 1 ETH, the feed says 2000
    const sell = comparePrices(q({ intent: { pay: 'ETH', receive: 'USDC', amount: '1', amountIn: 10n ** 18n, net: 'base' }, amountOut: 1_600_000_000n }), { USDC: 1, ETH: 2000 }, { pay: 18, receive: 6 });
    expect(sell).toMatchObject({ ok: false, sym: 'ETH', pool: 1600, feed: 2000, gapBps: 2000 });
  });

  it('uses the small reference quote on mainnet, so price impact is not counted twice', () => {
    const c = comparePrices(q({ amountOut: 4n * 10n ** 16n, ref: { amountIn: 5_000_000n, amountOut: 25n * 10n ** 14n } }), { USDC: 1, ETH: 2000 }, DEC);
    expect(c).toMatchObject({ ok: true, gapBps: 0 });
  });

  it('no fresh feed price: not ok, and on the test network no note (nothing to compare)', () => {
    const c = comparePrices(q(), { USDC: 1 }, DEC);
    expect(c).toMatchObject({ ok: false, why: 'ETH: no fresh price from a second source (Chainlink on Base) right now' });
    expect(gapText(c, true)).toBeUndefined();
    expect(gapText(c, false)).toMatch(/^Price check: ETH: no fresh price/);
  });

  it('mainnet blockers: waits for the check, stops on a failed one; the test network ignores it', () => {
    const m = q({ ref: { amountIn: 100_000_000n, amountOut: 5n * 10n ** 16n, self: true } });
    const base = { capUsdc: 1000, slippageBps: 50, sim: { ok: true } };
    expect(blockers(m, base)).toEqual(['Checking the price against a second source.']);
    expect(blockers(m, { ...base, price: { ok: false, text: 'Price check: far. The trade is stopped.' } })).toEqual(['Price check: far. The trade is stopped.']);
    expect(blockers(m, { ...base, price: { ok: false } })[0]).toMatch(/could not be compared/);
    expect(blockers(m, { ...base, price: { ok: true } })).toEqual([]);
    const t = q({ intent: { pay: 'USDC', receive: 'ETH', amount: '100', amountIn: 100_000_000n } });
    expect(blockers(t, { capUsdc: 1000, slippageBps: 50, price: { ok: false, text: 'x' } })).toEqual([]);
  });
});
