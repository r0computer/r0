// SEC-swapsrc (review F6/S1): on Base mainnet the quote, the reference quote, Chainlink's prices and the simulation all
// come through r0's relay and its node. A lying relay or node could make them agree on a bad price, and every check on
// the card would pass. Right before the wallet is asked to sign, this reads Chainlink's feeds again through the user's
// own wallet (EIP-1193 eth_call, the wallet's own node, not r0's), and, when the swap needs no approval first, runs the
// swap itself there as a call. The trade is stopped when that second party cannot answer, disagrees with r0's relay,
// prices the pool off the market, or says the least the trade can give is worth far less than what is paid.
import { decodeFunctionResult, formatUnits as fmt } from 'viem';
import { FEEDS, MAX_GAP_BPS, comparePrices, feedPrices, gapText } from './priceCheck.ts';
import { MAX_IMPACT_BPS, NETS, ROUTER_ABI, type Plan, type Quote, type Reader } from './swap.ts';

/** r0's relay and the wallet read the same feed at about the same block; they may differ by one feed update at most. */
export const FEED_AGREE_BPS = 100;

/** A Reader for Base that asks the browser wallet (EIP-1193) instead of r0's relay. It refuses to answer unless the
 *  wallet says it is on Base (chain 8453), so a wallet on another network can never stand in for Base. */
export function walletReader(eth: { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> }): Reader {
  return async (chain, calls) => {
    if (chain !== 'base') throw new Error('the wallet check is for Base only');
    const cid = await eth.request({ method: 'eth_chainId' });
    if (typeof cid !== 'string' || parseInt(cid, 16) !== NETS.base.chainId) throw new Error('your wallet is not on Base');
    return Promise.all(calls.map(async (c) => {
      try { return { result: await eth.request({ method: c.method, params: c.params }) }; }
      catch (e: any) { return { error: String(e?.message ?? e).slice(0, 120) }; }
    }));
  };
}

export type SecondCheck = { ok: boolean; text?: string; /** the wallet's Chainlink prices (for the per-trade limit) */ usd: Record<string, number>; /** whether the swap itself ran as a call through the wallet */ sim: 'ok' | 'skipped' | 'failed' };

const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const stop = (why: string, usd: Record<string, number> = {}, sim: SecondCheck['sim'] = 'skipped'): SecondCheck => ({ ok: false, usd, sim, text: `Second check through your wallet: ${why}. The trade is stopped and nothing was sent.` });

/** The check. `relayUsd`: the prices r0's relay gave for the same feeds. Never throws: any failure is a stop. */
export async function secondCheck(wallet: Reader, a: { q: Quote; plan: Plan; owner: string; slippageBps: number; relayUsd: Record<string, number> | undefined; now?: number }): Promise<SecondCheck> {
  const { q, plan } = a, { pay, receive } = q.intent;
  if ((q.intent.net ?? 'base-sepolia') !== 'base') return { ok: true, usd: {}, sim: 'skipped' };
  const T = NETS.base.tokens, tin = T[pay], tout = T[receive];
  let usd: Record<string, number>;
  try { usd = await feedPrices(wallet, [pay, receive], a.now); }
  catch (e: any) { return stop(`your wallet could not read Base (${String(e?.message ?? e).slice(0, 60)}); switch it to Base and try again`); }
  // 1. the wallet's own node must give fresh prices for both tokens
  const miss = [pay, receive].filter((s) => usd[s] === undefined);
  if (miss.length) return stop(`your wallet's connection gave no fresh Chainlink price for ${miss.join(' and ')}`, usd);
  // 2. and agree with what r0's relay said
  for (const s of [pay, receive]) {
    const r = a.relayUsd?.[s];
    if (r === undefined) return stop(`r0's relay gave no price for ${s} to compare with`, usd);
    const gap = Math.round(Math.abs(r / usd[s] - 1) * 10_000);
    if (gap > FEED_AGREE_BPS) return stop(`r0's relay says 1 ${s} is about ${r.toPrecision(5)} USD, your wallet's connection says ${usd[s].toPrecision(5)} USD (${pct(gap)} apart, more than ${pct(FEED_AGREE_BPS)}); one of them is wrong`, usd);
  }
  // 3. the pool's price (from r0's relay) against the wallet's prices
  const c = comparePrices(q, usd, { pay: tin.decimals, receive: tout.decimals });
  if (!c.ok) return stop(gapText(c, false)!.replace(/^Price check: /, '').replace(/\. The trade is stopped.*$/, ''), usd);
  // 4. the floor: what the signed transaction guarantees (at least minOut for at most maxIn), valued at the wallet's
  //    prices, may lose at most the price gap, the impact limit and the slippage the user chose
  const outUsd = Number(fmt(plan.minOut, tout.decimals)) * usd[receive], inUsd = Number(fmt(plan.maxIn, tin.decimals)) * usd[pay];
  const lossBps = inUsd > 0 ? Math.round((1 - outUsd / inUsd) * 10_000) : 10_000, allow = MAX_GAP_BPS + MAX_IMPACT_BPS + a.slippageBps;
  if (lossBps > allow) return stop(`the least this trade can give you (${fmt(plan.minOut, tout.decimals)} ${receive}, about ${outUsd.toFixed(2)} USD) is ${pct(lossBps)} below what it can take (about ${inUsd.toFixed(2)} USD) at Chainlink's prices, more than the ${pct(allow)} allowed`, usd);
  // 5. the swap itself through the wallet, when it needs no approval first (with one, the call would fail for lack of
  //    the approval; then steps 1 to 4 and r0's simulation stand)
  if (plan.txs.length !== 1) return { ok: true, usd, sim: 'skipped' };
  const t = plan.txs[0];
  const [r] = await wallet('base', [{ method: 'eth_call', params: [{ from: a.owner, to: t.to, data: t.data, ...(t.value ? { value: '0x' + t.value.toString(16) } : {}) }, 'latest'] }]).catch((e): { result?: unknown; error?: string }[] => [{ error: String(e?.message ?? e) }]);
  if (typeof r?.result !== 'string') return stop(`your wallet's node says this swap would fail (${String(r?.error ?? 'no answer').slice(0, 80)})`, usd, 'failed');
  try {
    const [first] = decodeFunctionResult({ abi: ROUTER_ABI, functionName: 'multicall', data: r.result as `0x${string}` }) as unknown as readonly `0x${string}`[];
    // the first inner call is the swap: exact input returns the amount out, exact output the amount paid
    const v = BigInt(first.slice(0, 66)), exOut = q.intent.out !== undefined;
    if (!exOut && v < plan.minOut) return stop(`your wallet's node says the swap gives ${fmt(v, tout.decimals)} ${receive}, less than the minimum ${fmt(plan.minOut, tout.decimals)}`, usd, 'failed');
    if (exOut && v > plan.maxIn) return stop(`your wallet's node says the swap takes ${fmt(v, tin.decimals)} ${pay}, more than the most ${fmt(plan.maxIn, tin.decimals)}`, usd, 'failed');
  } catch { return stop('your wallet\'s node gave an answer for the swap that could not be read', usd, 'failed'); }
  return { ok: true, usd, sim: 'ok' };
}

/** Feeds known for both tokens (all of r0's mainnet list has one). */
export const checkable = (q: Quote) => !!FEEDS[q.intent.pay] && !!FEEDS[q.intent.receive];
