// W-trade-chat: trading by typing. "buy 100 usd of eth", "sell half my usdc", "swap 0.1 eth to usdc" or, in Turkish,
// "100 dolarlik eth al" are read here, on the device, from the words the user typed themselves (never from an answer,
// a file, a web page or a stock record). The result is either a full order (the quote card opens), one short question
// for what is missing, a pick between listed tokens when a word looks like one of them (the address is shown, nothing
// is guessed), a "checks only" note for tokenized stocks, or a refusal. Questions ("should I buy eth?", "how do I buy
// eth?") are never orders. Pure: no network, no storage.
import { parseUnits } from 'viem';
import { latinDigits } from './digits.ts';
import { NETS, thousands, type Intent, type Net } from './swap.ts';
import { toEnglish, hindiTail, japaneseTail, isQuestion, type Tail } from './orderWords.ts';

export type Side = 'buy' | 'sell' | 'swap';
/** A part of the wallet's balance of the paying token, read on the device when the quote is made. */
export interface Part { num: number; den: number; label: string }
export interface Draft { side: Side; net: Net; pay?: string; receive?: string; amount?: string; part?: Part; /** the amount was written in dollars and is paid in USDC */ usd?: boolean;
  /** W-trade-out: "buy 0.1 eth": the exact amount of the token bought, as typed */ outAmount?: string }
export type Missing = 'amount' | 'pay' | 'receive';
export interface Option { symbol: string; address: string }
export interface StockRef { symbol: string; contract: string }
export type Order =
  | { kind: 'order'; intent: Intent; note?: string }
  | { kind: 'ask'; draft: Draft; missing: Missing[]; question: string }
  | { kind: 'pick'; draft: Draft; slot: 'pay' | 'receive'; word: string; options: Option[]; question: string }
  | { kind: 'stock'; stock: StockRef; text: string }
  | { kind: 'refuse'; text: string };

/** Words that start a question, in English and Turkish (the ten other languages: orderWords.ts): such a message is never an order. */
const QUESTION = /^(should|shall|how|what|whats|what's|why|when|where|which|who|whom|is|are|am|do|does|did|can|could|would|will|may|might|must|if|whether|nasil|nasıl|ne|neden|niye|niçin|hangi|kaç|kac)\b/i;
/** Turkish question particle as its own word ("eth alayim mi", "eth al mi"). */
const TR_Q = /(?:^|\s)m[ıiuü](?:y?[ıiuü]m|s[ıiuü]n|y[ıiuü]z|s[ıiuü]n[ıiuü]z|d[ıiuü]r)?(?=\s|$)/iu;
const POLITE = /^(?:please|pls|plz|kindly|ok|okay|now|i want to|i wanna|i'd like to|i would like to|i need to|let's|lets|go ahead and|lutfen|lütfen)\s+/i;
const POLITE_END = /\s+(?:please|pls|plz|now|for me|right now|lutfen|lütfen|hemen|simdi|şimdi)$/i;

const NUM = String.raw`(\d+(?:[.,]\d+)?)`;
const TOKW = String.raw`[$]?[\p{L}][\p{L}\p{N}]{0,11}(?:['’ʼ][\p{L}]{0,8})?`;
const USDW = String.raw`(?:usd|usdc|dollars?|dolar|bucks|\$)`;

/** A token word as typed: lower-cased, a Turkish ending after an apostrophe dropped ("eth'yi" -> "eth"). */
const bare = (w: string) => w.toLowerCase().replace(/['’ʼ]\p{L}*$/u, '').replace(/^\$/, '').normalize('NFKC');
/** Dollar words: paid in USDC; the card says so. */
const isUsd = (w: string) => /^(?:usd|usdc|dollars?|dolar|dolarl[ıi]k|bucks|\$)$/.test(bare(w) || '$');
const ALIAS: Record<string, string> = { usd: 'USDC', usdc: 'USDC', dollar: 'USDC', dollars: 'USDC', dolar: 'USDC', bucks: 'USDC', eth: 'ETH', ether: 'ETH', ethereum: 'ETH', ethers: 'ETH' };
/** Names people use for a listed token that are a different token on chain: offered as a pick, address shown. */
const NEAR: Record<string, string> = { btc: 'cbBTC', bitcoin: 'cbBTC', wbtc: 'cbBTC', weth: 'ETH', aerodrome: 'AERO' };
/** Letters that look alike across scripts and digits, folded before comparing with the list. */
const FOLD: Record<string, string> = { '0': 'o', '1': 'l', '5': 's', 'а': 'a', 'е': 'e', 'о': 'o', 'с': 'c', 'р': 'p', 'х': 'x', 'в': 'b', 'т': 't', 'н': 'h', 'к': 'k', 'м': 'm', 'і': 'i', 'ı': 'i' };
const fold = (s: string) => [...s.toLowerCase()].map((c) => FOLD[c] ?? c).join('').replace(/l/g, 'i');

function lev(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

type Tok = { sym: string } | { near: string[] } | { stock: StockRef } | { unknown: string };
/** One token word, resolved only against the fixed list of this network (and the stock list, to say "checks only"). */
function token(w: string, n: Net, stock?: (w: string) => StockRef | undefined): Tok {
  const b = bare(w), list = NETS[n].tokens;
  const exact = Object.keys(list).find((k) => k.toLowerCase() === b);
  if (exact) return { sym: exact };
  if (ALIAS[b] && list[ALIAS[b]]) return { sym: ALIAS[b] };
  if (NEAR[b] && list[NEAR[b]]) return { near: [NEAR[b]] };
  const s = stock?.(w.replace(/['’ʼ]\p{L}*$/u, '').replace(/^\$/, ''));
  if (s) return { stock: s };
  const f = fold(b), near = Object.keys(list).filter((k) => k.length >= 3 && (fold(k) === f || (b.length >= 3 && lev(fold(k), f) <= 1)));
  if (near.length) return { near };
  return { unknown: w.replace(/['’ʼ]\p{L}*$/u, '') };
}

type Src = { amount?: string; usd?: boolean; part?: Part; tok?: string };
/** What is paid: "100 usdc", "$100", "100 dollars", "half my usdc", "25% of my eth", "usdc'min yarisini", or a token. */
function src(s: string): Src | undefined {
  const t = s.trim();
  let m: RegExpExecArray | null;
  if ((m = new RegExp(String.raw`^\$\s?${NUM}$|^${NUM}\s?\$$|^${NUM}\s?(?:usd|dollars?|dolar|bucks)$`, 'iu').exec(t))) return { amount: m[1] ?? m[2] ?? m[3], usd: true };
  if ((m = new RegExp(String.raw`^${NUM}\s?(${TOKW})$`, 'iu').exec(t))) return { amount: m[1], tok: m[2] };
  const PART = String.raw`(half|all|everything|a quarter|quarter|a third|\d{1,3}(?:[.,]\d+)?\s?%|%\s?\d{1,3})`;
  if ((m = new RegExp(String.raw`^${PART}(?:\s+of)?(?:\s+(?:my|the))?\s+(${TOKW})$`, 'iu').exec(t))) return { part: part(m[1]), tok: m[2] };
  if ((m = new RegExp(String.raw`^(?:all|tüm|tum|bütün|butun)\s+(${TOKW})$`, 'iu').exec(t))) return { part: part('all'), tok: m[1] };
  // Turkish: "usdc'min yarisini", "eth'imin tamamini", "usdc'nin %50'sini"
  if ((m = new RegExp(String.raw`^(${TOKW})\s+(yar[ıi]s[ıi](?:n[ıi])?|tamam[ıi](?:n[ıi])?|hepsi(?:ni)?|çeyre[ğg]i(?:ni)?|ceyre[ğg]i(?:ni)?|%\s?\d{1,3}['’]?\p{L}*)$`, 'iu').exec(t))) return { part: part(m[2]), tok: m[1] };
  if ((m = new RegExp(String.raw`^(?:yar[ıi]m)\s+(${TOKW})$`, 'iu').exec(t))) return { part: part('half'), tok: m[1] };
  if (new RegExp(String.raw`^(?:my\s+|the\s+)?(${TOKW})$`, 'iu').test(t)) return { tok: t.replace(/^(?:my|the)\s+/i, '') };
  return undefined;
}
function part(w: string): Part {
  const x = w.toLowerCase();
  if (/^(half|yar)/.test(x)) return { num: 1, den: 2, label: 'half' };
  if (/^(all|everything|tamam|hepsi|tüm|tum|bütün|butun)/.test(x)) return { num: 1, den: 1, label: 'all' };
  if (/quarter|çeyre|ceyre/.test(x)) return { num: 1, den: 4, label: 'a quarter' };
  if (/third/.test(x)) return { num: 1, den: 3, label: 'a third' };
  const p = Number(x.replace(/[^\d.,]/g, '').replace(',', '.'));
  return { num: Math.round(p * 100), den: 10_000, label: `${p}%` };
}

type Shape = { side: Side; pay?: Src; receive?: string; /** "buy 0.1 eth": an amount of what is bought */ outAmount?: string } | undefined;

/** The sentence's shape, English first, then Turkish (verb at the end). */
function shape(t: string): Shape {
  let m: RegExpExecArray | null;
  const T = String.raw`(${TOKW})`;
  // English: buy
  if ((m = /^(?:buy|purchase|get)\s+(.+?)\s+(?:with|using|for|paying)\s+(.+)$/iu.exec(t))) {
    const left = src(m[1]), right = src(m[2]);
    if (left?.amount && left.tok && !left.usd && right?.tok && !right.amount && !right.part) return { side: 'buy', receive: left.tok, outAmount: left.amount, pay: { tok: right.tok } };
    if (left?.tok && !left.amount && !left.part && right) return { side: 'buy', receive: left.tok, pay: right };
    return undefined;
  }
  if ((m = /^(?:buy|purchase|get)\s+(.+?)\s+(?:of|worth of|worth|in)\s+(.+)$/iu.exec(t))) {
    const left = src(m[1]), right = src(m[2]);
    if (left && (left.amount || left.part) && right?.tok && !right.amount && !right.part) return { side: 'buy', pay: left, receive: right.tok };
    return undefined;
  }
  if ((m = new RegExp(String.raw`^(?:buy|purchase|get)\s+(.+?)\s+${T}$`, 'iu').exec(t))) {
    const left = src(m[1]);
    if (left?.usd) return { side: 'buy', pay: left, receive: m[2] }; // "buy $100 eth"
  }
  if ((m = /^(?:buy|purchase)\s+(.+)$/iu.exec(t))) {
    const x = src(m[1]);
    if (!x?.tok) return undefined;
    if (x.amount && !x.usd) return { side: 'buy', receive: x.tok, outAmount: x.amount };
    if (!x.amount && !x.part) return { side: 'buy', receive: x.tok };
    return undefined;
  }
  // English: sell, swap
  if ((m = /^(sell|swap|convert|exchange|trade|change|turn)\s+(.+?)\s+(?:to|for|into|in|->|\u2192|=>)\s+(.+)$/iu.exec(t))) {
    const left = src(m[2]), right = src(m[3]);
    if (left && right?.tok && !right.amount && !right.part) return { side: m[1].toLowerCase() === 'sell' ? 'sell' : 'swap', pay: left, receive: right.tok };
    return undefined;
  }
  if ((m = /^(sell|swap|convert|exchange|trade)\s+(.+)$/iu.exec(t))) {
    const x = src(m[2]);
    if (x?.tok || x?.usd) return { side: m[1].toLowerCase() === 'sell' ? 'sell' : 'swap', pay: x };
    return undefined;
  }
  // Turkish: "100 dolarlik eth al", "100 usdc'lik eth al", "100 usdc ile eth al", "eth al", "0.1 eth sat",
  // "0.1 eth'yi usdc'ye cevir", "usdc'min yarisini sat"
  const VERB_TR = String.raw`(al|satın al|satin al|sat|çevir|cevir|takas et|değiştir|degistir|dönüştür|donustur|bozdur)`;
  if ((m = new RegExp(String.raw`^${NUM}\s?(?:\$|${USDW})['’]?l[ıiuü]k\s+${T}\s+(?:al|satın al|satin al)$`, 'iu').exec(t))) return { side: 'buy', pay: { amount: m[1], usd: true }, receive: m[2] };
  if ((m = new RegExp(String.raw`^${NUM}\s?(${TOKW})['’]?l[ıiuü]k\s+${T}\s+(?:al|satın al|satin al)$`, 'iu').exec(t))) return { side: 'buy', pay: { amount: m[1], tok: m[2] }, receive: m[3] };
  if ((m = new RegExp(String.raw`^(.+?)\s+ile\s+${T}\s+(?:al|satın al|satin al)$`, 'iu').exec(t))) { const p = src(m[1]); return p ? { side: 'buy', pay: p, receive: m[2] } : undefined; }
  if ((m = new RegExp(String.raw`^(.+?)\s+${T}\s+${VERB_TR}$`, 'iu').exec(t)) && /['’ʼ](?:y?[ae]|n?[ae])$/iu.test(m[2])) {
    // "0.1 eth'yi usdc'ye sat": the second token takes the dative ending
    const p = src(m[1].replace(/['’ʼ](?:y?[iıuü]|n?[iıuü])$/u, ''));
    if (p && !/^(al|satın al|satin al)$/i.test(m[3])) return { side: /^sat$/i.test(m[3]) ? 'sell' : 'swap', pay: p, receive: m[2] };
  }
  if ((m = new RegExp(String.raw`^(.+?)\s+${VERB_TR}$`, 'iu').exec(t))) {
    const verb = m[2].toLowerCase(), x = src(m[1].replace(/['’ʼ](?:y?[iıuü]|n?[iıuü])$/u, ''));
    if (!x?.tok && !x?.usd) return undefined;
    if (/^(al|satın al|satin al)$/.test(verb)) {
      if (x.part) return undefined;
      if (x.amount && !x.usd) return { side: 'buy', receive: x.tok, outAmount: x.amount };
      return x.usd ? undefined : { side: 'buy', receive: x.tok };
    }
    return { side: verb === 'sat' ? 'sell' : 'swap', pay: x };
  }
  return undefined;
}

/** LANG-10: a verb-first message in one of eight more languages, read as English; Hindi and Japanese by their own shapes. */
function otherShape(t: string): Shape {
  const en = toEnglish(t);
  if (en) return shape(en);
  return tailShape(hindiTail(t) ?? japaneseTail(t));
}
function tailShape(x: Tail | undefined): Shape {
  if (!x) return undefined;
  const one = new RegExp(String.raw`^${TOKW}$`, 'iu');
  const p = x.pay !== undefined ? src(x.pay) : undefined;
  if (x.pay !== undefined && !p) return undefined;
  if (x.side === 'buy') {
    if (!x.receive) return undefined;
    if (p) return one.test(x.receive) && (p.amount || p.part || p.tok) ? { side: 'buy', pay: p, receive: x.receive } : undefined;
    const r = src(x.receive);
    if (!r?.tok || r.part || r.usd) return undefined;
    return r.amount ? { side: 'buy', receive: r.tok, outAmount: r.amount } : { side: 'buy', receive: r.tok };
  }
  if (!p || (!p.tok && !p.usd)) return undefined;
  if (x.receive === undefined) return { side: x.side, pay: p };
  return one.test(x.receive) ? { side: x.side, pay: p, receive: x.receive } : undefined;
}

/** Reads an order from the user's own typed words. Undefined when the text is not an order at all (most messages). */
export function parseOrder(text: string, n: Net = 'base-sepolia', stock?: (w: string) => StockRef | undefined): Order | undefined {
  let t = latinDigits(text).trim().replace(/\s+/g, ' ');
  if (!t || t.length > 120 || /[?\uff1f]\s*$/.test(t) || t.startsWith('\u00bf') || t.includes('\n')) return undefined;
  t = t.replace(/[.!]+$/, '');
  for (let i = 0; i < 3; i++) t = t.replace(POLITE, '').replace(POLITE_END, '');
  if (QUESTION.test(t) || TR_Q.test(t) || isQuestion(t)) return undefined;
  const sh = shape(t) ?? otherShape(t);
  if (!sh) return undefined;
  const d: Draft = { side: sh.side, net: n };
  const label = NETS[n].name;
  // Tokens: each word against the fixed list. A stock ends the order (checks only); a near word asks; an unknown word
  // refuses, but only when the rest reads as an order (an amount, or a listed token on the other side): "trade secrets
  // for dummies" or "sell it" are ordinary messages.
  const resolved: Partial<Record<'pay' | 'receive', string>> = {};
  if (sh.pay?.usd) resolved.pay = 'USDC';
  const words: ['pay' | 'receive', string][] = [];
  if (sh.pay?.tok && !sh.pay.usd) words.push(['pay', sh.pay.tok]);
  if (sh.receive) words.push(['receive', sh.receive]);
  const res = words.map(([slot, w]) => ({ slot, w, r: isUsd(w) && NETS[n].tokens.USDC ? { sym: 'USDC' } as Tok : token(w, n, stock) }));
  const st = res.find((x) => 'stock' in x.r);
  if (st && 'stock' in st.r) return { kind: 'stock', stock: st.r.stock, text: stockText(st.r.stock) };
  for (const x of res) if ('sym' in x.r) resolved[x.slot] = x.r.sym;
  const unk = res.find((x) => 'unknown' in x.r);
  if (unk) {
    const evidence = sh.pay?.amount !== undefined || sh.pay?.part !== undefined || sh.outAmount !== undefined || Object.keys(resolved).length > 0;
    return evidence ? { kind: 'refuse', text: `"${(unk.r as { unknown: string }).unknown}" is not on r0's list for ${label} (${list(n)}). r0 never looks a token up by its name, so a look-alike token cannot be bought by mistake.` } : undefined;
  }
  const near = res.find((x) => 'near' in x.r);
  if (near && 'near' in near.r) {
    Object.assign(d, resolved);
    if (sh.pay?.amount) d.amount = sh.pay.amount;
    if (sh.pay?.usd) d.usd = true;
    if (sh.pay?.part) d.part = sh.pay.part;
    if (sh.outAmount !== undefined) d.outAmount = sh.outAmount;
    const options = near.r.near.map((s) => ({ symbol: s, address: NETS[n].tokens[s].native ? 'native ETH' : NETS[n].tokens[s].address }));
    return { kind: 'pick', draft: d, slot: near.slot, word: bare(near.w), options, question: `"${bare(near.w)}" is not on r0's list for ${label}. Did you mean ${options.map((o) => `${o.symbol} (${o.address})`).join(' or ')}?` };
  }
  Object.assign(d, resolved);
  if (sh.outAmount !== undefined) d.outAmount = sh.outAmount;
  if (sh.pay?.amount) d.amount = sh.pay.amount;
  if (sh.pay?.usd) d.usd = true;
  if (sh.pay?.part) d.part = sh.pay.part;
  return finish(d);
}

const list = (n: Net) => { const l = Object.keys(NETS[n].tokens); return `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`; };
const stockText = (s: StockRef) => `${s.symbol} is a tokenized stock (${s.contract}). r0 can check it, but buying or selling tokenized stocks here is off: issuers limit who may hold them by country and eligibility, and r0 has not confirmed those limits. Use the check above for the facts.`;

/** A draft with what the user filled in from the question; checked the same way as typed words. */
export function finish(d: Draft): Order {
  if (d.amount) d = { ...d, amount: latinDigits(d.amount) };
  if (d.outAmount) d = { ...d, outAmount: latinDigits(d.outAmount) };
  const N = NETS[d.net], missing: Missing[] = [];
  if (!d.pay) missing.push('pay');
  if (!d.receive) missing.push('receive');
  if (!d.amount && !d.part && !d.outAmount) missing.push('amount');
  if (d.pay && d.receive && d.pay === d.receive) return { kind: 'refuse', text: 'Pick two different tokens.' };
  if (missing.length) return { kind: 'ask', draft: d, missing, question: question(d, missing) };
  const pay = d.pay!, receive = d.receive!, t = N.tokens[pay];
  if (!t || !N.tokens[receive]) return { kind: 'refuse', text: `Only ${list(d.net)} on ${N.name}.` };
  const note = d.usd && pay === 'USDC' ? 'Dollars are paid in USDC.' : undefined;
  if (d.outAmount !== undefined) {
    // W-trade-out: the amount bought, exactly as typed; the quote finds what it costs.
    const o = d.outAmount.trim(), r = N.tokens[receive];
    if (!/^\d+(?:[.,]\d+)?$/.test(o)) return { kind: 'refuse', text: 'Write the amount as a number, for example "buy 0.1 ETH with USDC".' };
    if (thousands(o)) return { kind: 'refuse', text: `"${o}" can mean ${o.replace(',', '')} or ${o.replace(',', '.')}. Write it without the comma.` };
    const clean = o.replace(',', '.');
    if ((clean.split('.')[1] ?? '').length > r.decimals) return { kind: 'refuse', text: `${receive} has ${r.decimals} decimals; use fewer digits after the point.` };
    const out = parseUnits(clean, r.decimals);
    if (out <= 0n) return { kind: 'refuse', text: 'The amount must be more than zero.' };
    return { kind: 'order', intent: { pay, receive, amount: `the cost of ${clean} ${receive}`, amountIn: 0n, out, ...(d.net !== 'base-sepolia' ? { net: d.net } : {}) } };
  }
  if (d.part) {
    if (t.native && d.part.num >= d.part.den) return { kind: 'refuse', text: 'All of your ETH would leave nothing for the network fee. Write an amount, or a part such as half.' };
    if (!(d.part.num > 0) || d.part.num > d.part.den) return { kind: 'refuse', text: 'The part must be more than 0% and at most 100%.' };
    return { kind: 'order', intent: { pay, receive, amount: `${d.part.label} of your ${pay}`, amountIn: 0n, part: { num: d.part.num, den: d.part.den, label: d.part.label }, ...(d.net !== 'base-sepolia' ? { net: d.net } : {}) }, note };
  }
  const a = d.amount!.trim();
  if (!/^\d+(?:[.,]\d+)?$/.test(a)) return { kind: 'ask', draft: { ...d, amount: undefined }, missing: ['amount'], question: question(d, ['amount']) };
  if (thousands(a)) return { kind: 'refuse', text: `"${a}" can mean ${a.replace(',', '')} or ${a.replace(',', '.')}. Write it without the comma.` };
  const clean = a.replace(',', '.');
  if ((clean.split('.')[1] ?? '').length > t.decimals) return { kind: 'refuse', text: `${pay} has ${t.decimals} decimals; use fewer digits after the point.` };
  const amountIn = parseUnits(clean, t.decimals);
  if (amountIn <= 0n) return { kind: 'refuse', text: 'The amount must be more than zero.' };
  return { kind: 'order', intent: { pay, receive, amount: clean, amountIn, ...(d.net !== 'base-sepolia' ? { net: d.net } : {}) }, note };
}

function question(d: Draft, m: Missing[]): string {
  const has = (x: Missing) => m.includes(x);
  if (has('receive') && has('amount')) return `Sell ${d.pay ?? 'what'}: how much, and for which token?`;
  if (has('receive')) return `${d.part ? `Sell ${d.part.label} of your ${d.pay}` : `Sell ${d.amount} ${d.pay}`} for which token?`;
  if (has('pay') && has('amount')) return `Buy ${d.receive}: pay with which token, and how much?`;
  if (has('pay')) return d.outAmount ? `Buy ${d.outAmount} ${d.receive}: pay with which token?` : `Pay with which token?`;
  return `How much ${d.pay} do you want to pay${d.side === 'buy' ? ` for ${d.receive}` : ` for ${d.receive}`}?`;
}

/** The tokens a question may offer for a slot: the fixed list minus the other side. */
export const choices = (d: Draft, slot: 'pay' | 'receive') => Object.keys(NETS[d.net].tokens).filter((s) => s !== (slot === 'pay' ? d.receive : d.pay));

/** The stock lookup for parseOrder from keldrin's list kept on this device: the token's own symbol in any case
 *  ("nvdac"), or its ticker ("nvda"), which in an order can only mean the token. */
export const stockFinder = (list: { s: string; c: string }[]) => (w: string): StockRef | undefined => {
  const x = w.toLowerCase();
  const t = list.find((t) => t.s.toLowerCase() === x) ?? (x.length >= 2 ? list.find((t) => /[A-Z0-9]c$/.test(t.s) && t.s.slice(0, -1).toLowerCase() === x) : undefined);
  return t ? { symbol: t.s, contract: t.c } : undefined;
};
