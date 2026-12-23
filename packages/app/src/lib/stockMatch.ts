// K1-chat: people type the stock into the chat ("is AMD up today?"), not into Wallet. This device keeps keldrin's list
// of identity-verified tokenized stocks (symbol, token address, company name; the same list for everyone, refreshed
// once a day through r0's relay) and looks for them in the message being typed, here. Nothing about the message is sent:
// only a tap on "Check AMDc with keldrin" sends that one token address (lib/stockCheck.ts).

export interface StockToken { s: string; c: string; n: string }
export interface StockHit { symbol: string; contract: string; name: string }

const LIST_KEY = 'r0-stocks-list'; // public data; r0- prefix: a panic wipe removes it
const DAY = 24 * 3600_000;

/** Upper-case words that are far more often something else than a ticker: these match only as $AI, AIc or an address. */
const COMMON = new Set(('AI A I AM AN ARE AS AT BE BY CEO CFO CTO CPU GPU TEE TPU API APP ETH BTC USD USDC EUR GBP DO GO HE IF IN IS IT ME MY NO OF OK ON OR SO TO UP US WE UK EU TV PC IP ID PR HR IQ PDF FAQ CEO UTC GMT NYSE SEC IPO ETF ALL ANY NEW NOW ONE TWO BIG CAN FOR HAS HOW OUT SEE TOP WAY WHO WHY YES YOU LOL OMG FYI ASAP DM PM AM RE MA PS DIY AR VR UX UI OS SQL CSS HTML JSON XML HTTP URL SDK CLI LLM GPT RAM SSD USB EV NFT DAO DEX CEX L2 OP ZK').split(' '));
const SUFFIX = /[\s,]+(incorporated|inc\.?|corporation|corp\.?|company|co\.?|limited|ltd\.?|plc|holdings?|group|n\.v\.|s\.a\.|ag|se|pbc|class [a-c]|common stock|ordinary shares?|\(the\)|& co\.?)$/i;

/** The part of a company name people type: "NVIDIA Corporation" -> "NVIDIA", "Alphabet Inc. Class A" -> "Alphabet". */
export function nameCore(n: string): string {
  let s = n.trim();
  for (let i = 0; i < 4; i++) { const t = s.replace(SUFFIX, '').trim(); if (t === s) break; s = t; }
  return s.replace(/,$/, '').replace(/\.com$/i, '').replace(/^the\s+/i, '');
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const underlying = (sym: string) => (/[A-Z0-9]c$/.test(sym) ? sym.slice(0, -1) : sym);

/** Stocks named in `text`, in the order they appear, at most `max`. Pure (tested). */
export function matchStocks(text: string, list: StockToken[], max = 2): StockHit[] {
  const found: { at: number; t: StockToken }[] = [];
  const add = (at: number, t: StockToken) => { if (!found.some((f) => f.t.c === t.c)) found.push({ at, t }); };
  if (!text || !list.length) return [];
  const byAddr = new Map(list.map((t) => [t.c.toLowerCase(), t]));
  for (const m of text.matchAll(/0x[0-9a-fA-F]{40}/g)) { const t = byAddr.get(m[0].toLowerCase()); if (t) add(m.index!, t); }
  const bySym = new Map<string, StockToken>(), byBase = new Map<string, StockToken>();
  for (const t of list) { bySym.set(t.s, t); byBase.set(underlying(t.s).toUpperCase(), t); }
  for (const m of text.matchAll(/(^|[^\w$.])(\$?)([A-Za-z][A-Za-z0-9.]{0,10})(?![\w])/g)) {
    const dollar = !!m[2], w = m[3].replace(/\.$/, ''), at = m.index! + m[1].length;
    const exact = bySym.get(w); // keldrin's own symbol, as written: NVDAc
    if (exact) { add(at, exact); continue; }
    const t = byBase.get(w.toUpperCase());
    if (!t) continue;
    if (dollar) { add(at, t); continue; } // $nvda
    if (w === w.toUpperCase() && w.length >= 2 && !COMMON.has(w)) add(at, t); // NVDA, not "nvda" or "AI"
  }
  for (const t of list) {
    const core = nameCore(t.n);
    if (core.length < 4 || COMMON.has(core.toUpperCase())) continue;
    const re = new RegExp(`(^|[^\\w])(${esc(core)})(?![\\w])`, 'gi');
    for (const m of text.matchAll(re)) {
      const w = m[2];
      if (w[0] !== w[0].toUpperCase() || w[0] === w[0].toLowerCase()) continue; // "Apple", "NVIDIA", not "apple"
      add(m.index! + m[1].length, t); break;
    }
  }
  return found.sort((a, b) => a.at - b.at).slice(0, max).map(({ t }) => ({ symbol: t.s, contract: t.c, name: t.n }));
}

/** The list this device keeps, if any (no network). */
export function keptStockList(): StockToken[] {
  try { const v = JSON.parse(localStorage.getItem(LIST_KEY) ?? 'null'); return Array.isArray(v?.tokens) ? v.tokens : []; } catch { return []; }
}

let loading: Promise<StockToken[]> | undefined, failedAt = 0; // after a failure, no new try for an hour
/** The list, refreshed through the relay when it is older than a day. Never throws: no list means no chips. */
export function stockList(cfg: import('./api.ts').Config): Promise<StockToken[]> {
  let kept: { at?: number; tokens?: StockToken[] } | null = null;
  try { kept = JSON.parse(localStorage.getItem(LIST_KEY) ?? 'null'); } catch { kept = null; }
  if (kept?.tokens && typeof kept.at === 'number' && Date.now() - kept.at < DAY) return Promise.resolve(kept.tokens);
  if (Date.now() - failedAt < 3600_000) return Promise.resolve(kept?.tokens ?? []);
  return (loading ??= (async () => {
    try {
      const [{ ohttpJson }, { ohttp }] = await Promise.all([import('../../../attest/src/client.ts'), import('./api.ts')]);
      const r = await ohttpJson<{ tokens?: unknown }>(ohttp(cfg), 'GET', '/stocks/list');
      const tokens = Array.isArray(r.data?.tokens) ? (r.data.tokens as any[]).filter((t) => typeof t?.s === 'string' && /^0x[0-9a-fA-F]{40}$/.test(t?.c) && typeof t?.n === 'string').slice(0, 2000).map((t) => ({ s: t.s.slice(0, 16), c: t.c, n: t.n.slice(0, 80) })) : [];
      if (r.status === 200 && tokens.length) { try { localStorage.setItem(LIST_KEY, JSON.stringify({ at: Date.now(), tokens })); } catch { /* full */ } return tokens; }
    } catch { /* offline or busy: keep what we have */ }
    failedAt = Date.now();
    return kept?.tokens ?? [];
  })().finally(() => { loading = undefined; }));
}

/** K1-chat: added inside the encrypted request when the question names a stock and no keldrin record is attached, so
 *  the model does not invent a price. Names only the symbols it found. */
export function stockRule(hits: StockHit[]): string | undefined {
  if (!hits.length) return undefined;
  const names = hits.map((h) => h.symbol).join(' and ');
  return `The user's message names a tokenized stock (${names}). No live data about it is attached. Do not state or guess its current price, NAV or other live market figures. If the user asks for any of them, do not just say you have no live data: tell them to tap "Check ${hits[0].symbol} with keldrin" above the message box, which attaches keldrin's verified record, and then ask again.`;
}
