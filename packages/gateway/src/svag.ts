// SVAG-in: facts from SVAG's own open data (svagbot.com/api/v1, free, no key) for a question asked in an r0 chat: what
// a wallet has received, who launched a token and where its fees go, what a creator's tokens earned. r0's server asks,
// so SVAG sees r0's server and never the visitor's IP; the app asks r0 only through the relay, so r0 does not see the IP
// next to the address. One address or one X handle per request, a fixed host, no redirects, size and time limits, the
// answer cut to the fields the record uses with every string length-limited: a third party's data, never instructions.
// The log holds the status only, never an address or a handle. Answers are kept 5 minutes, the launch list 6 hours
// (SVAG answers 429 when asked too often).
import type { Req, Res } from './types.ts';
import { json } from './types.ts';
import { Gate } from './ratelimit.ts';
import { log } from './log.ts';

export const SVAG = (process.env.R0_SVAG ?? 'https://svagbot.com').replace(/\/$/, '');
export const SVAG_TOKEN = '0xb200000000000000000000c6bfaaf26aad50f901';
const ADDR = /^0x[0-9a-fA-F]{40}$/, HANDLE = /^@?[A-Za-z0-9_]{1,15}$/;
const CACHE_MS = 5 * 60_000, CACHE_MAX = 300, LIST_MS = 6 * 3600_000, LIST_MAX = 500, BODY_MAX = 400_000;

export interface SvagDeps { fetchImpl?: typeof fetch; base?: string; perMin?: number; timeoutMs?: number; now?: () => number }

const CTRL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const str = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(CTRL, ' ').trim().slice(0, n) || undefined : undefined);
const num = (v: unknown) => { const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof x === 'number' && Number.isFinite(x) ? x : undefined; };
const addr = (v: unknown) => (typeof v === 'string' && ADDR.test(v) ? v : undefined);
const tx = (v: unknown) => (typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v) ? v : typeof v === 'string' ? /\/tx\/(0x[0-9a-fA-F]{64})$/.exec(v)?.[1] : undefined);
const iso = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) && Number.isFinite(Date.parse(v)) ? v : undefined);
const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? v : undefined);
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
const arr = (v: unknown, n: number): any[] => (Array.isArray(v) ? v.slice(0, n) : []);
/** A token's ticker or name, written by its creator: letters, digits and a few signs only, short. */
const label = (v: unknown, n: number) => str(v, n)?.replace(/[^\p{L}\p{N} .,'&()$-]/gu, '').trim() || undefined;
const pct = (o: any) => (o && typeof o === 'object' ? { launchpad: num(o.launchpad), svagProtocol: num(o.svagProtocol), creator: num(o.creator), holders: num(o.holders), burn: num(o.burn) } : undefined);

export interface SvagListToken { s: string; n: string; c: string; by?: string }
export function trimList(j: any): SvagListToken[] {
  const out: SvagListToken[] = [];
  for (const t of arr(j?.tokens, LIST_MAX)) {
    const s = str(t?.symbol, 20), c = addr(t?.address);
    if (!s || !c || !/^[\p{L}\p{N}$]{1,20}$/u.test(s)) continue;
    out.push({ s, n: label(t?.name, 60) ?? s, c, by: str(t?.creator, 16)?.match(/^@[A-Za-z0-9_]{1,15}$/)?.[0] });
  }
  return out;
}

export function trimWallet(w: any, e: any) {
  const sr = w?.stocksReceived ?? {}, hr = w?.holderRewards ?? {};
  return {
    address: addr(w?.address),
    received: { antc: num(sr.antc), payouts: num(sr.payouts), rank: num(sr.rank), firstAt: iso(e?.firstAt), lastAt: iso(sr.lastAt) ?? iso(e?.lastAt),
      latest: arr(sr.latest, 5).map((x) => ({ antc: num(x?.amountAntc), at: iso(x?.at), tx: tx(x?.tx) })).filter((x) => x.antc !== undefined && x.at) },
    holderRewards: { antc: num(hr.antc), usd: num(hr.usd), days: num(hr.days), payouts: arr(hr.payouts, 10).map((x) => ({ date: day(x?.date), antc: num(x?.antc), usd: num(x?.usd), tx: tx(x?.basescan) })).filter((x) => x.date && x.antc !== undefined) },
    qualifiesForHolderRewards: bool(w?.qualifiesForHolderRewards),
    prizes: arr(w?.claudePrizes, 5).map((p) => ({ prize: str(p?.prize, 80), wonAt: iso(p?.wonAt), status: str(p?.status, 20), tx: tx(p?.prizeTx) })),
    dividendTokens: arr(w?.launchedTokenDividends, 10).map((d) => addr(d?.token)).filter(Boolean) as string[],
  };
}

export function trimToken(t: any, bd: any) {
  const f = t?.fees ?? {};
  const burn = bd?.burn ?? {}, div = bd?.dividends ?? {};
  return {
    address: addr(t?.address), symbol: label(t?.symbol, 20), name: label(t?.name, 60), creator: str(t?.creator, 16)?.match(/^@[A-Za-z0-9_]{1,15}$/)?.[0],
    launchpad: str(t?.launchpad, 20), launchedAt: iso(t?.launchedAt), pair: label(t?.pair, 12), kind: str(t?.kind, 12),
    lifetimeVolumeUsd: num(t?.lifetimeVolumeUsd), lifetimeTrades: num(t?.lifetimeTrades),
    fees: { buyTaxPct: num(f.buyTaxPct), sellTaxPct: num(f.sellTaxPct),
      split: f.split && typeof f.split === 'object' ? { creatorPct: num(f.split.creatorPct), holdersPct: num(f.split.holdersPct), burnPct: num(f.split.burnPct) } : undefined,
      earnedUsd: f.earnedUsd && typeof f.earnedUsd === 'object' ? { creator: num(f.earnedUsd.creator), holders: num(f.earnedUsd.holders), burned: num(f.earnedUsd.burned), svagProtocol: num(f.earnedUsd.svagProtocol) } : undefined,
      buy: pct(f.wherePctOfTrade?.buy), sell: pct(f.wherePctOfTrade?.sell) },
    burn: bd ? { on: bool(burn.on), burnedTokens: num(burn.burnedTokens), burnedPctOfSupply: num(burn.burnedPctOfSupply), burnedValueUsd: num(burn.burnedValueUsd) } : undefined,
    dividends: bd ? { on: bool(div.on), paidIn: label(div.paidIn, 12), minHolding: num(div.minHolding), holdersEarnedUsd: num(div.holdersEarnedUsd) } : undefined,
    launchTx: tx(t?.launchTx),
  };
}

export function trimCreator(c: any) {
  const tt = c?.totals ?? {}, eu = tt.earnedUsd ?? {};
  return {
    creator: str(c?.creator, 16)?.match(/^@[A-Za-z0-9_]{1,15}$/)?.[0], launched: bool(c?.launched), earnedUsd: num(c?.earnedUsd),
    totals: { tokens: num(tt.tokens), lifetimeVolumeUsd: num(tt.lifetimeVolumeUsd), lifetimeTrades: num(tt.lifetimeTrades), holdersUsd: num(eu.holders), burnedUsd: num(eu.burned) },
    tokens: arr(c?.tokens, 20).map((t) => ({ symbol: label(t?.symbol, 20), name: label(t?.name, 60), address: addr(t?.address), launchedAt: iso(t?.launchedAt), launchpad: str(t?.launchpad, 20),
      creatorPct: num(t?.fees?.split?.creatorPct), holdersPct: num(t?.fees?.split?.holdersPct), burnPct: num(t?.fees?.split?.burnPct), creatorUsd: num(t?.fees?.earnedUsd?.creator), holdersUsd: num(t?.fees?.earnedUsd?.holders) }))
      .filter((t) => t.symbol && t.address),
  };
}

class Busy extends Error {}
class Gone extends Error {}

export function svagRoutes(d: SvagDeps = {}) {
  const base = (d.base ?? SVAG).replace(/\/$/, '');
  const fetchImpl = d.fetchImpl ?? fetch;
  const now = d.now ?? Date.now;
  const gate = new Gate(d.perMin ?? 30, 3);
  const cache = new Map<string, { at: number; body: object }>();
  let list: { at: number; tokens: SvagListToken[]; wallets?: number } | undefined, listing: Promise<typeof list> | undefined;

  async function get(path: string): Promise<any> {
    const x = await fetchImpl(`${base}/api/v1/${path}`, { headers: { accept: 'application/json', 'user-agent': 'r0 (r0.computer)' }, signal: AbortSignal.timeout(d.timeoutMs ?? 12_000), redirect: 'error' });
    if (x.status === 429) throw new Busy();
    if (x.status === 404) throw new Gone();
    const text = (await x.text()).slice(0, BODY_MAX);
    if (!x.ok) throw new Error(`svag ${x.status}`);
    return JSON.parse(text);
  }
  async function loadList() {
    if (list && now() - list.at < LIST_MS) return list;
    return (listing ??= (async () => {
      try {
        const j = await get('launches?limit=100&sort=new');
        const tokens = trimList(j);
        if (!tokens.length) throw new Error('empty list');
        let wallets: number | undefined;
        try { wallets = num((await get('payouts'))?.totals?.wallets); } catch { wallets = list?.wallets; }
        list = { at: now(), tokens, wallets };
        log({ event: 'svag_list', status: 200, count: tokens.length });
      } catch (e) {
        log({ event: 'svag_list', status: e instanceof Busy ? 429 : 502 });
        if (!list) throw e; // an older list beats none
      } finally { listing = undefined; }
      return list;
    })());
  }

  const listRoute = async (r: Req): Promise<Res> => {
    if (r.via !== 'ohttp') return json(403, { error: 'SVAG data only through the relay' });
    try {
      const l = await loadList();
      return json(200, { source: 'svag', fetchedAt: new Date(l!.at).toISOString(), tokens: l!.tokens }, { 'cache-control': 'no-store' });
    } catch (e) { return e instanceof Busy ? json(503, { error: 'svag_busy' }, { 'retry-after': '60' }) : json(502, { error: 'svag_down' }); }
  };

  const ask = async (r: Req): Promise<Res> => {
    if (r.via !== 'ohttp') return json(403, { error: 'SVAG data only through the relay' });
    let q: { q?: unknown };
    try { q = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
    const t = typeof q?.q === 'string' ? q.q.trim() : '';
    if (!ADDR.test(t) && !HANDLE.test(t)) return json(400, { error: 'one wallet or token address, or one X handle' });
    const key = t.toLowerCase().replace(/^@/, ADDR.test(t) ? '' : '@');
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_MS) return json(200, hit.body, { 'cache-control': 'no-store' });
    return gate.run(async () => {
      try {
        let body: object;
        const fetchedAt = new Date(now()).toISOString();
        if (!ADDR.test(t)) {
          body = { source: 'svag', fetchedAt, kind: 'creator', creator: trimCreator(await get(`creators/${encodeURIComponent(t.replace(/^@/, ''))}`)) };
        } else {
          let l: typeof list; try { l = await loadList(); } catch { l = list; }
          const isToken = key === SVAG_TOKEN || !!l?.tokens.some((x) => x.c.toLowerCase() === key);
          if (isToken) {
            const tok = await get(`launches/${t}`);
            let bd: any; try { bd = await get(`launches/${t}/burn-dividends`); } catch (e) { if (e instanceof Busy) throw e; }
            body = { source: 'svag', fetchedAt, kind: 'token', official: key === SVAG_TOKEN, token: trimToken(tok, bd) };
          } else {
            const w = await get(`wallets/${t}`);
            let e: any; try { e = await get(`earned/${t}?limit=1`); } catch (x) { if (x instanceof Busy) throw x; }
            body = { source: 'svag', fetchedAt, kind: 'wallet', wallets: l?.wallets, wallet: trimWallet(w, e) };
          }
        }
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
        cache.set(key, { at: now(), body });
        log({ event: 'svag_ask', status: 200 });
        return json(200, body, { 'cache-control': 'no-store' });
      } catch (e) {
        if (e instanceof Busy) { log({ event: 'svag_ask', status: 429 }); return json(503, { error: 'svag_busy' }, { 'retry-after': '60' }); }
        if (e instanceof Gone) { log({ event: 'svag_ask', status: 404 }); return json(404, { error: 'svag_unknown' }); }
        log({ event: 'svag_ask', status: 502 }); return json(502, { error: 'svag_down' });
      }
    }, () => json(503, { error: 'busy' }, { 'retry-after': '30' }));
  };
  return { 'GET /svag/list': listRoute, 'POST /svag/ask': ask };
}
