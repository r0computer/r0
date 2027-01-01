// K1-chat: people type the stock into the chat ("is AMD up today?"), not into Wallet. This device keeps keldrin's list
// of identity-verified tokenized stocks (symbol, token address, company name; the same list for everyone, refreshed
// once a day through r0's relay) and looks for them in the message being typed, here. Nothing about the message is sent:
// only a tap on "Check AMDc with keldrin" sends that one token address (lib/stockCheck.ts).

export interface StockToken { s: string; c: string; n: string }
/** via 'token': the token itself was named (AMDc in any case, or its address); 'stock': the company or its ticker
 *  (AMD, Nvidia, "amd hissesi"), so the user may mean the share, not the token: the check is offered, never assumed. */
export interface StockHit { symbol: string; contract: string; name: string; via: 'token' | 'stock' }

const LIST_KEY = 'r0-stocks-list'; // public data; r0- prefix: a panic wipe removes it
const DAY = 24 * 3600_000;

/** Upper-case words that are far more often something else than a ticker: these match only as $AI, AIc or an address. */
const COMMON = new Set(('AI A I AM AN ARE AS AT BE BY CEO CFO CTO CPU GPU TEE TPU API APP ETH BTC USD USDC EUR GBP DO GO HE IF IN IS IT ME MY NO OF OK ON OR SO TO UP US WE UK EU TV PC IP ID PR HR IQ PDF FAQ CEO UTC GMT NYSE SEC IPO ETF ALL ANY NEW NOW ONE TWO BIG CAN FOR HAS HOW OUT SEE TOP WAY WHO WHY YES YOU LOL OMG FYI ASAP DM PM AM RE MA PS DIY AR VR UX UI OS SQL CSS HTML JSON XML HTTP URL SDK CLI LLM GPT RAM SSD USB EV NFT DAO DEX CEX L2 OP ZK').split(' '));
/** K1-wen: keldrin tickers that are ordinary words (in English or in the languages people write to r0) or crypto
 *  words, so people type them for something else ("wen token", "buy now", "to the moon"). As a bare ticker these never
 *  count, in any case, even next to "stock": only the keldrin symbol (WENc), its address or the company name does.
 *  Picked by hand from keldrin's 569 verified tickers on Base (2026-12-23), plus words that may join the list. */
const WORDS = new Set(('ALL ANT APP ARM BALL BE BILL BIRD BOOT BOX BROS BUD CAKE CAN CAT CC DASH DAVE DELL DIS DNA DOCS EAT ECHO ES EVER FIG FIGS FLY FOUR FUN GAME GAP GLUE HALO HE HOG IRON IT JACK LI LITE LOVE LUV MANE MED MU NET NEXT NN NOK NOW ON ONTO OPEN OWL PATH PEP PHAT PLAY PLUG PR PS PUMP QUIT REAL ROOT RUM RUN SAIL SAM SAN SAP SE SERV SIRI SNAP SNOW SO TAP TEAM TRIP UI VALE VERA WAY WING WOLF WOOF YELP YOU ' +
  'LOW BIG MOON HIGH TOP GOOD BEST HOT COOL SAFE SURE NICE WIN WOW YES HUGE KEY').split(' '));
/** Crypto symbols and slang among (or near) keldrin's tickers: like WORDS, and not even as $WEN, which names a coin. */
const CRYPTO = new Set(('WEN MOON PUMP DUMP TRON QNT USDE PURR VVV COMP CAKE ELF MIR PI FUN GT ANT GAME BIRD ECHO PENG ETHB OPEN REAL S W ' +
  'GM GN WAGMI NGMI HODL FOMO FUD APE DEGEN REKT LFG BULL BEAR WHALE GAS MINT BURN STAKE PEPE DOGE SHIB BONK WIF SOL BASE USDT ARB OP UNI LINK AAVE CRV LDO MKR SNX TRX HYPE SUI TAO JUP ENA ONDO AERO').split(' '));
/** K1-wen: company names (as people type them) that are also ordinary or crypto words ("Target price", "Strategy
 *  for 2027", "Tron"): these count only next to a share word, as a lower-case ticker does. Same source as WORDS. */
const NAMEWORDS = new Set('ball block booking celsius coherent compass dave harrow lucid opera oracle people root snap southern strategy stride strive target toast tron vale visa affirm'.split(' '));
const SUFFIX = /[\s,]+(incorporated|inc\.?|corporation|corp\.?|company|co\.?|limited|ltd\.?|plc|holdings?|group|n\.v\.|s\.a\.|ag|se|pbc|class [a-c]|common stock|ordinary shares?|\(the\)|& co\.?)$/i;

/** The part of a company name people type: "NVIDIA Corporation" -> "NVIDIA", "Alphabet Inc. Class A" -> "Alphabet". */
export function nameCore(n: string): string {
  let s = n.trim();
  for (let i = 0; i < 4; i++) { const t = s.replace(SUFFIX, '').trim(); if (t === s) break; s = t; }
  return s.replace(/,$/, '').replace(/\.com$/i, '').replace(/^the\s+/i, '');
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const underlying = (sym: string) => (/[A-Z0-9]c$/.test(sym) ? sym.slice(0, -1) : sym);
/** K1-fix: keldrin symbols that are ordinary words in lower case; these match only as written (DISc, FUNc). */
const WORDC = new Set(['disc', 'func', 'runc', 'mirc', 'sync', 'spec', 'epic', 'zinc', 'arc', 'doc', 'mac', 'sec', 'etc', 'pic', 'tic', 'soc', 'cc']);
/** Words around a name that say the user means a share ("amd hissesi", "nvidia stock price", "aktie", "株価"), in the
 *  languages people write to r0 in most. A lower-case ticker or name counts only next to one of them. */
const STOCKWORD = String.raw`(?:stocks?|shares?|share price|price|prices|ticker|equity|token|tokens|hisse\p{L}*|fiyat\p{L}*|borsa\p{L}*|aktie\p{L}*|kurs\p{L}*|preis|acci[oó]n(?:es)?|cotizaci[oó]n|actions?|cours|prix|azion\p{L}*|prezzo|a[cç][aã]o|a[cç][oõ]es|pre[cç]o|aandeel|aandelen|akcj\p{L}*|cena|акци\p{L}*|цен\p{L}*|株\p{L}*|股\p{L}*|주식|주가|saham|harga|cổ phiếu|giá|शेयर|कीमत|भाव|दाम|価格|値段)`;
const AFTER = new RegExp(String.raw`^(?:['’ʼ]\p{L}{0,4})?\s*${STOCKWORD}(?![\p{Script=Latin}\p{N}])`, 'iu');
/** K1-wen: a bare lower-case ticker needs a word that means the share itself: not "token" or "price", which people
 *  write about coins ("wen token", "sol price"). */
const SHAREWORD = String.raw`(?:stocks?|shares?|equity|hisse\p{L}*|borsa\p{L}*|aktie\p{L}*|acci[oó]n(?:es)?|azion\p{L}*|a[cç][aã]o|a[cç][oõ]es|aandeel|aandelen|akcj\p{L}*|акци\p{L}*|株\p{L}*|股\p{L}*|주식|주가|saham|cổ phiếu|शेयर)`;
const AFTER_SHARE = new RegExp(String.raw`^(?:['’ʼ]\p{L}{0,4})?\s*${SHAREWORD}(?![\p{Script=Latin}\p{N}])`, 'iu');
/** KELD-fix: words that say the message is about the token, not the share ("tokenized TSLA on Base", "who issues
 *  NVDAc", "the contract of Tesla on Base"), in the same languages as STOCKWORD. A ticker or name in such a message
 *  counts as the token, so the app asks before sending. "price" and "stock" are not here: "tesla stock price" stays
 *  the share. */
const TOKENCTX = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:tokeni[sz]\p{L}*|tokens?|on-?chain|on\s+base|coinbase|contracts?|issuer\p{L}*|issu(?:es|ed|ing)|mint\p{L}*|jetons?|tokenis\p{L}*|tokeniz\p{L}*|tokenizz\p{L}*|kontrat\p{L}*|zincir\s*üst\p{L}*|ihra[cç]\p{L}*|vertr[aä]g\p{L}*|emittent\p{L}*|contrat\p{L}*|contrato\p{L}*|contratt\p{L}*|emisor\p{L}*|emisi\p{L}*|emittente|[ée]metteur|kontrak\p{L}*|penerbit|hợp đồng|टोकन|कॉन्ट्रैक्ट|токен\p{L}*|контракт\p{L}*|эмитент\p{L}*|トークン|コントラクト|発行|代币|合约|發行|发行|토큰|컨트랙트|발행)(?![\p{Script=Latin}\p{N}])`, 'iu');
/** KELD-fix: the message speaks of a tokenized stock at all ("is tokenized SpaceX on base real?"), named or not. */
const TOKENIZED = /(?<![\p{L}\p{N}])(?:tokeni[sz]\p{L}*|tokenizz\p{L}*|токенизир\p{L}*|トークン化|代币化|代幣化|토큰화|(?:stock|share|equity)\s+tokens?|xstocks?)(?![\p{Script=Latin}\p{N}])/iu;
export const speaksOfTokenizedStock = (text: string) => TOKENIZED.test(text);
const BEFORE = new RegExp(String.raw`(?:^|[^\p{L}\p{N}])(?:stock|stocks|shares? of|hisse|aktie|action|acci[oó]n|azioni|a[cç][oõ]es|saham|cổ phiếu|акци[ия])\s+$`, 'iu');
/** Turkish case endings written onto a name without the apostrophe ("amdcnin", "amdcye"); with it they need nothing. */
const TR_END = /^(?:n[iıuü]n|[iıuü]n|y?[eaiıuü]|[dt][ea]n?|l[ea]r|s[iı])(?![\p{L}\p{N}])/u;
/** Letters and digits of Latin script: a match must not sit inside a longer Latin word ("disco"), but may touch
 *  another script ("AMDc株価", "амд"). */
const L_BEFORE = String.raw`(?<![\p{Script=Latin}\p{N}_$.])`;

type Prepared = { byAddr: Map<string, StockToken>; bySym: Map<string, StockToken>; byLower: Map<string, StockToken>; byBase: Map<string, StockToken>; names: { t: StockToken; core: string; re: RegExp }[] };
const prep = new WeakMap<StockToken[], Prepared>();
/** The lookups for one list, built once per list (the matcher runs on every pause in typing). */
function prepared(list: StockToken[]): Prepared {
  let p = prep.get(list);
  if (p) return p;
  p = { byAddr: new Map(list.map((t) => [t.c.toLowerCase(), t])), bySym: new Map(), byLower: new Map(), byBase: new Map(), names: [] };
  for (const t of list) {
    p.bySym.set(t.s, t); p.byBase.set(underlying(t.s).toUpperCase(), t);
    const lo = t.s.toLowerCase();
    if (underlying(t.s).length >= 3 && t.s !== underlying(t.s) && !WORDC.has(lo)) p.byLower.set(lo, t);
    const core = nameCore(t.n);
    if (core.length < 4 || COMMON.has(core.toUpperCase())) continue;
    p.names.push({ t, core: core.toLowerCase(), re: new RegExp(String.raw`${L_BEFORE}(${esc(core)})(?![\p{Script=Latin}\p{N}_])`, 'giu') });
  }
  prep.set(list, p);
  return p;
}

/** Stocks named in `text`, in the order they appear, at most `max`. Pure (tested). */
export function matchStocks(text: string, list: StockToken[], max = 2): StockHit[] {
  const found: { at: number; t: StockToken; via: StockHit['via'] }[] = [], spans: [number, number][] = [];
  const add = (at: number, t: StockToken, via: StockHit['via'], len = t.s.length) => {
    spans.push([at, at + len]);
    const f = found.find((x) => x.t.c === t.c);
    if (!f) found.push({ at, t, via }); else if (via === 'token') f.via = 'token'; // "AMD (AMDc)" is the token
  };
  if (!text || !list.length) return [];
  const { byAddr, bySym, byLower, byBase, names } = prepared(list);
  for (const m of text.matchAll(/0x[0-9a-fA-F]{40}/g)) { const t = byAddr.get(m[0].toLowerCase()); if (t) add(m.index!, t, 'token', 42); }
  const stockNear = (at: number, end: number) => AFTER.test(text.slice(end, end + 40)) || BEFORE.test(text.slice(Math.max(0, at - 20), at));
  const shareNear = (at: number, end: number) => AFTER_SHARE.test(text.slice(end, end + 40)) || BEFORE.test(text.slice(Math.max(0, at - 20), at));
  const word = new RegExp(String.raw`${L_BEFORE}(\$?)(\p{Script=Latin}[\p{Script=Latin}\p{N}.]{0,10})(?![\p{Script=Latin}\p{N}_])`, 'gu');
  for (const m of text.matchAll(word)) {
    const dollar = !!m[1], w = m[2].replace(/\.$/, ''), at = m.index! + (dollar ? 1 : 0), end = at + w.length;
    const exact = bySym.get(w); // keldrin's own symbol, as written: NVDAc
    if (exact) { add(at, exact, 'token', w.length); continue; }
    const lower = byLower.get(w.toLowerCase()); // amdc, AMDC, Amdc
    if (lower) { add(at, lower, 'token', w.length); continue; }
    // "amdcnin": a Turkish ending written onto the token's name
    let glued: StockToken | undefined;
    for (let n = w.length - 1; !dollar && !glued && n >= 4; n--) { const k = byLower.get(w.slice(0, n).toLowerCase()); if (k && TR_END.test(w.slice(n))) glued = k; }
    if (glued) { add(at, glued, 'token', w.length); continue; }
    const t = byBase.get(w.toUpperCase());
    if (!t) continue;
    const up = w.toUpperCase();
    if (dollar) { if (!CRYPTO.has(up)) add(at, t, 'stock', w.length); continue; } // $nvda, $NOW; not $WEN
    if (COMMON.has(up) || WORDS.has(up) || CRYPTO.has(up)) continue; // "wen token", "buy NOW", "AI"
    if (w === up && w.length >= 2) { add(at, t, 'stock', w.length); continue; } // NVDA
    if (w.length >= 3 && shareNear(at, end)) add(at, t, 'stock', w.length); // "amd hissesi", "nvda stock"; not "amd token"
  }
  const low = text.toLowerCase();
  for (const { t, core, re } of names) {
    if (!low.includes(core)) continue; // most names are not in the text: skip the pattern
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const w = m[1], at = m.index!;
      // "Apple", "NVIDIA" anywhere; "nvidia", "apple" only as a share ("nvidia stock price", "apple hissesi")
      if (NAMEWORDS.has(core) ? !shareNear(at, at + w.length) : (w[0] !== w[0].toUpperCase() || w[0] === w[0].toLowerCase()) && !stockNear(at, at + w.length)) continue;
      add(at, t, 'stock', w.length); break;
    }
  }
  // KELD-fix: a share named in a message about the token is the token ("is tokenized TSLA on Base real?"). The names
  // themselves are blanked first, so "Coinbase stock" is not the token because of its own name.
  if (found.some((f) => f.via === 'stock')) {
    let rest = text;
    for (const [a, b] of spans) rest = rest.slice(0, a) + ' '.repeat(Math.max(0, Math.min(b, rest.length) - a)) + rest.slice(b);
    if (TOKENCTX.test(rest)) for (const f of found) f.via = 'token';
  }
  return found.sort((a, b) => a.at - b.at).slice(0, max).map(({ t, via }) => ({ symbol: t.s, contract: t.c, name: t.n, via }));
}

/** The list this device keeps, if any (no network). */
let keptRaw: string | null = null, keptList: StockToken[] = [];
export function keptStockList(): StockToken[] {
  try {
    const raw = localStorage.getItem(LIST_KEY);
    if (raw !== keptRaw) { keptRaw = raw; const v = JSON.parse(raw ?? 'null'); keptList = Array.isArray(v?.tokens) ? v.tokens : []; } // the same list object while unchanged
    return keptList;
  } catch { return []; }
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

/** K1-chat, K1-fix, KELD-fix: added inside the encrypted request when the question names a stock (or speaks of a
 *  tokenized stock) and no keldrin record is attached, so the model does not invent a price, an issuer or terms. Names
 *  only the symbols it found. The app itself offers the check under the answer: the model must not send the user
 *  looking for buttons. */
export function stockRule(hits: StockHit[], tokenized = false): string | undefined {
  if (!hits.length && !tokenized) return undefined;
  const tokens = hits.filter((h) => h.via === 'token'), shares = hits.filter((h) => h.via === 'stock');
  const L: string[] = [];
  if (tokens.length) L.push(`The user's message names ${tokens.map((h) => `${h.symbol}, a tokenized stock on Base that keldrin lists for ${nameCore(h.name) || h.name}`).join(', and ')}. It is not a company, a product or a chip.`);
  if (shares.length) L.push(`The user's message names the share of ${shares.map((h) => `${nameCore(h.name) || h.name} (a tokenized version, ${h.symbol}, trades on Base)`).join(' and ')}.`);
  if (!hits.length) L.push('The user\'s message asks about a tokenized stock or asset. It is not on the list of identity-verified tokenized stocks this app holds, so nothing about it has been checked.');
  L.push('No checked record and no live market data are attached to this message. You have no live price, NAV or market figure: if the user asks for one, say in your first sentence that you have no live price, and do not guess or give any number from memory.');
  L.push('Without a checked record you also do not know whether such a token exists or is genuine, who issues it, its terms, its backing or custody, the rights of holders, redemption, its supply or its contract address. Do not answer any of these from memory, do not name possible issuers or platforms, and do not describe how such tokens usually work: say in one short sentence that this is unknown without a checked record.');
  L.push('Do not tell the user to tap, open or check anything in the app. Answer in the language of the user\'s message.');
  return L.join(' ');
}
