// K1: facts about a Coinbase tokenized stock on Base from keldrin's free, keyless Asset Check
// (GET /v1/assets/{contract or ticker}/check). r0's server asks, so keldrin never sees the user's IP; the app asks r0 only
// through the relay, so r0 does not see the IP next to the ticker either. Only the ticker or the contract address is
// sent. The answer is cut to the fields the report needs, every string length-limited: it is a third party's text and
// the app treats it as data. r0 never pays for keldrin's paid answers and never sends anything else.
import type { Req, Res } from './types.ts';
import { json } from './types.ts';
import { Gate } from './ratelimit.ts';
import { log } from './log.ts';

export const KELDRIN = (process.env.R0_KELDRIN ?? 'https://usekeldrin.co').replace(/\/$/, '');
const TICKER = /^[A-Za-z][A-Za-z0-9]{0,11}$/, ADDR = /^0x[0-9a-fA-F]{40}$/;
const CACHE_MS = 5 * 60_000, CACHE_MAX = 300;
/** K1-chat: keldrin's token list is read at most every 6 hours (about 1 MB, 569 tokens on 2026-12-23). */
const LIST_MS = 6 * 3600_000, LIST_MAX = 2000;

export interface StocksDeps { fetchImpl?: typeof fetch; base?: string; perMin?: number; timeoutMs?: number; now?: () => number }

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);
/** Evidence: a flat list of short key/value pairs (no nested objects, no long text). */
function evidence(e: any): Record<string, string> {
  if (!e || typeof e !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(e).slice(0, 10)) { const s = str(v, 160); if (s !== undefined && /^[a-z0-9_]{1,40}$/i.test(k)) out[k] = s; }
  return out;
}
export function trimCheck(j: any) {
  const d = j?.data ?? {};
  return {
    token: ADDR.test(String(d.token)) ? String(d.token) : undefined,
    symbol: str(d.symbol, 16), status: str(d.status, 40), statusRule: str(d.status_rule, 400),
    checks: (Array.isArray(d.checks) ? d.checks : []).slice(0, 20).map((c: any) => ({
      id: str(c?.id, 40), result: str(c?.result, 16), code: str(c?.code, 60), detail: str(c?.detail, 300), observedAt: str(c?.observed_at, 40), evidence: evidence(c?.evidence),
    })),
  };
}

/** K1-chat: the identity-verified tokens only, as { s: symbol, c: contract, n: company name }, every field checked
 *  and length-limited. The app matches a message against it on the device, so nothing about the message is sent. */
export function trimList(j: any): { s: string; c: string; n: string }[] {
  const rows = Array.isArray(j?.data) ? j.data : [];
  const out: { s: string; c: string; n: string }[] = [];
  for (const a of rows) {
    if (out.length >= LIST_MAX) break;
    if (a?.identity_state !== 'verified' || Number(a?.chain_id) !== 8453) continue;
    const sym = str(a.symbol, 16), c = String(a.contract_address ?? '');
    if (!sym || !/^[A-Za-z][A-Za-z0-9.]{0,15}$/.test(sym) || !ADDR.test(c)) continue;
    out.push({ s: sym, c, n: (str(a.name, 80) ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').trim() });
  }
  return out;
}

export function stocksRoutes(d: StocksDeps = {}) {
  const base = (d.base ?? KELDRIN).replace(/\/$/, '');
  const fetchImpl = d.fetchImpl ?? fetch;
  const now = d.now ?? Date.now;
  const gate = new Gate(d.perMin ?? 60, 4);
  const cache = new Map<string, { at: number; body: object }>();
  const check = async (r: Req): Promise<Res> => {
    if (r.via !== 'ohttp') return json(403, { error: 'stock data only through the relay' });
    let q: { q?: unknown };
    try { q = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
    const t = typeof q.q === 'string' ? q.q.trim() : '';
    if (!TICKER.test(t) && !ADDR.test(t)) return json(400, { error: 'a ticker (letters and digits) or a token contract address' });
    const key = t.toLowerCase();
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_MS) return json(200, hit.body, { 'cache-control': 'no-store' });
    return gate.run(async () => {
      try {
        const x = await fetchImpl(`${base}/v1/assets/${encodeURIComponent(t)}/check`, { headers: { accept: 'application/json', 'x-keldrin-client': 'r0' }, signal: AbortSignal.timeout(d.timeoutMs ?? 12_000), redirect: 'error' });
        const text = (await x.text()).slice(0, 200_000);
        let j: any; try { j = JSON.parse(text); } catch { j = undefined; }
        if (x.status === 400 || x.status === 404) { log({ event: 'stocks_check', status: x.status }); return json(404, { error: str(j?.error?.message ?? j?.error ?? j?.message, 200) ?? 'keldrin does not know this token' }); }
        if (!x.ok || !j) { log({ event: 'stocks_check', status: 502 }); return json(502, { error: `keldrin answered ${x.status}` }); }
        const body = { source: 'keldrin', fetchedAt: new Date(now()).toISOString(), resolved: { symbol: str(x.headers.get('x-keldrin-resolved-symbol'), 16), contract: ADDR.test(x.headers.get('x-keldrin-resolved-contract') ?? '') ? x.headers.get('x-keldrin-resolved-contract') : undefined }, check: trimCheck(j) };
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
        cache.set(key, { at: now(), body });
        log({ event: 'stocks_check', status: 200 });
        return json(200, body, { 'cache-control': 'no-store' });
      } catch { log({ event: 'stocks_check', status: 502 }); return json(502, { error: 'keldrin did not answer' }); }
    }, () => json(503, { error: 'busy, try again in a minute' }, { 'retry-after': '30' }));
  };
  let list: { at: number; body: object } | undefined, listing: Promise<Res> | undefined;
  const listRoute = async (r: Req): Promise<Res> => {
    if (r.via !== 'ohttp') return json(403, { error: 'stock data only through the relay' });
    if (list && now() - list.at < LIST_MS) return json(200, list.body, { 'cache-control': 'no-store' });
    return (listing ??= (async () => {
      try {
        const x = await fetchImpl(`${base}/v1/assets`, { headers: { accept: 'application/json', 'x-keldrin-client': 'r0' }, signal: AbortSignal.timeout(d.timeoutMs ?? 20_000), redirect: 'error' });
        const text = (await x.text()).slice(0, 8_000_000);
        const rows = x.ok ? trimList(JSON.parse(text)) : [];
        if (!rows.length) throw new Error(`keldrin answered ${x.status}`);
        list = { at: now(), body: { source: 'keldrin', fetchedAt: new Date(now()).toISOString(), tokens: rows } };
        log({ event: 'stocks_list', status: 200, count: rows.length });
        return json(200, list.body, { 'cache-control': 'no-store' });
      } catch {
        log({ event: 'stocks_list', status: 502 });
        return list ? json(200, list.body, { 'cache-control': 'no-store' }) : json(502, { error: 'keldrin did not answer' }); // an older list beats none
      } finally { listing = undefined; }
    })());
  };
  return { 'POST /stocks/check': check, 'GET /stocks/list': listRoute };
}
