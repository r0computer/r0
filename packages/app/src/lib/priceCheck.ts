// W-trade-easy (7): a second price source for the trade card. The quote comes from one Uniswap v3 pool; a pool can be
// thin or pushed off the market price. This reads Chainlink's price feeds on Base mainnet (USD prices from many
// exchanges, published onchain) through r0's relay, with no address in the request, and compares. On the test network
// the pools hold test tokens, so the gap is shown as a plain note; on Base mainnet a gap above the limit, or a feed that
// cannot be read or is stale, stops the Buy button.
import { decodeFunctionResult, encodeFunctionData, parseAbi } from 'viem';
import type { Quote, Reader } from './swap.ts';

/** Chainlink feeds on Base mainnet (8 decimals), each checked onchain 2026-12-23: description() gave the pair named
 *  here. maxAge: the oldest answer accepted, in seconds (above the feed's own heartbeat). */
export const FEEDS: Record<string, { feed: `0x${string}`; pair: string; maxAge: number }> = {
  ETH: { feed: '0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70', pair: 'ETH / USD', maxAge: 3_600 },
  USDC: { feed: '0x7e860098F58bBFC8648a4311b374B1D669a2bc6B', pair: 'USDC / USD', maxAge: 90_000 },
  cbBTC: { feed: '0x07DA0E54543a844a80ABE69c8A12F22B3aA59f9D', pair: 'cbBTC / USD', maxAge: 90_000 },
  cbETH: { feed: '0xd7818272B9e248357d13057AAb0B417aF31E817d', pair: 'CBETH / USD', maxAge: 90_000 },
  AERO: { feed: '0x4EC5970fC728C5f65ba413992CD5fF6FD70fcfF0', pair: 'AERO / USD', maxAge: 90_000 },
};
/** The pool and the feeds may differ by up to 3% before the card says so (fees and price impact are inside it). */
export const MAX_GAP_BPS = 300;

const AGG = parseAbi(['function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)']);
const CALL = encodeFunctionData({ abi: AGG, functionName: 'latestRoundData' });

/** USD prices of the two tokens, from the feeds, in one relay request on Base. Missing, negative or stale answers are
 *  left out (the caller decides what that means). */
export async function feedPrices(read: Reader, syms: string[], now = Date.now()): Promise<Record<string, number>> {
  const list = syms.filter((s) => FEEDS[s]);
  if (!list.length) return {};
  const r = await read('base', list.map((s) => ({ method: 'eth_call', params: [{ to: FEEDS[s].feed, data: CALL }, 'latest'] })));
  const out: Record<string, number> = {};
  list.forEach((s, i) => {
    const x = r[i]?.result;
    if (typeof x !== 'string' || x.length < 2 + 64 * 5) return;
    try {
      const [, answer, , updatedAt] = decodeFunctionResult({ abi: AGG, functionName: 'latestRoundData', data: x as `0x${string}` }) as readonly [bigint, bigint, bigint, bigint, bigint];
      const age = now / 1000 - Number(updatedAt);
      if (answer <= 0n || age > FEEDS[s].maxAge || age < -300) return;
      out[s] = Number(answer) / 1e8;
    } catch { /* malformed: left out */ }
  });
  return out;
}

export type PriceCheck =
  | { ok: true; gapBps: number; pool: number; feed: number; sym: string }
  | { ok: false; gapBps?: number; pool?: number; feed?: number; sym?: string; why: string };

const usdText = (v: number) => (v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 1 ? v.toFixed(2) : v.toPrecision(3));

/** Compare the pool's rate with the feeds' rate. The pool side uses the small reference quote when there is one
 *  (mainnet), so the trade's own price impact (limited separately) does not count twice. The price is said for the
 *  token that is not USDC, in USD. */
export function comparePrices(q: Quote, usd: Record<string, number>, decimals: { pay: number; receive: number }): PriceCheck {
  const { pay, receive } = q.intent;
  const sym = pay === 'USDC' ? receive : pay;
  if (usd[pay] === undefined || usd[receive] === undefined) {
    const miss = [pay, receive].filter((s) => usd[s] === undefined);
    return { ok: false, sym, why: `${miss.join(' and ')}: no fresh price from a second source (Chainlink on Base) right now` };
  }
  const inAmt = q.ref ? q.ref.amountIn : q.intent.amountIn, outAmt = q.ref ? q.ref.amountOut : q.amountOut;
  if (inAmt <= 0n || outAmt <= 0n) return { ok: false, sym, why: 'the pool gave no price' };
  const poolRate = (Number(outAmt) / 10 ** decimals.receive) / (Number(inAmt) / 10 ** decimals.pay); // receive per pay
  // USD price of `sym` from each source; the gap is the pool's price against the feed's, as the card says it
  const pool = sym === receive ? usd[pay] / poolRate : poolRate * usd[receive];
  const feed = usd[sym];
  const gapBps = Math.round(Math.abs(pool / feed - 1) * 10_000);
  if (gapBps > MAX_GAP_BPS) return { ok: false, gapBps, pool, feed, sym, why: `this pool prices 1 ${sym} at about ${usdText(pool)} USD, ${(gapBps / 100).toFixed(1)}% away from ${usdText(feed)} USD on Chainlink's ${FEEDS[sym]?.pair ?? sym + ' / USD'} feed` };
  return { ok: true, gapBps, pool, feed, sym };
}

/** The sentence for the card. Test network: a note (test pools are not market prices). Mainnet: why Buy is stopped. */
export function gapText(c: PriceCheck, test: boolean): string | undefined {
  if (c.ok) return undefined;
  if (test) return c.gapBps !== undefined ? `Price check: ${c.why}. Test tokens have no value, so this does not matter here; on Base mainnet this trade would be stopped.` : undefined;
  return `Price check: ${c.why}. The trade is stopped: compare the price elsewhere, then get a new quote.`;
}
