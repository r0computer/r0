// LCARD: a launch card. A creator plans a token in a Verified chat with fixed instructions (LCARD_SYSTEM): the model
// reviews each draft and points out risks and unclear promises, then gets the final plan once and answers with a fixed
// JSON read-back. That answer's normal r0 receipt covers the final plan (anchored in the hourly batch), so only a
// fingerprint and a time are on Base: no new contract, no new transaction type.
//
// The card is a link or a file, like a shared answer (share.ts): r0 stores nothing readable. It holds the receipt of
// the read-back with the messages the creator chose to open (the fixed instructions, the final plan and the read-back
// always; the drafts and the AI's reviews optionally, each review then with its own receipt), and at launch the token
// address with a signature from the plan's wallet. Everything here is offline and pure; the viewer's device adds the
// receipt checks (network) and the chain reads (lib/launchChain.ts).
//
// The card never rates a token. It shows whether a plan was kept, not whether the token is good.
import type { Receipt } from './receipt.ts';
import { canonical } from './receipt.ts';
import { partLeaf, partsHash, partsOf, partSalt, type Parts } from './parts.ts';
import { sealedError, isObj, onlyKeys, pipe, MAX_FILE_BYTES, MAX_JSON_BYTES, type SharedReceipt, type OpenPart, type ShareReply, type SharePayload } from './share.ts';
import { DATE_RE } from './dateLine.ts';
import { IDENTITY_RE } from './identityLine.ts';
import { b64url, b64urlDecode, hexToBytes, enc, dec } from './bytes.ts';
import type { Check } from './types.ts';

export const CARD_PREFIX = '#/lc/';
export const MAX_CARD_LINK = 32_000;
const MAX_READ = 40_000;
export const MAX_REVIEWS = 8;

// ---------------------------------------------------------------- the plan

export interface Plan {
  v: 1;
  /** the wallet that launches the token or becomes its admin; only it can tie a token to this plan */
  wallet: string;
  name: string;
  ticker: string;
  /** picture address the token will use (https:// or ipfs://), as text: the card never loads it */
  image?: string;
  links: string[];
  /** total supply in whole tokens (digits only) */
  supply?: string;
  /** share of the supply the creator keeps, and the addresses where it sits (own wallets, a lock) */
  share: { percent: number; at: string[] };
  lock?: { percent: number; until: string; at: string };
  fees: string;
  promises: string;
}

export const LIMITS = { name: 64, ticker: 16, url: 300, links: 6, at: 3, fees: 600, promises: 1200, question: 1500 } as const;
const ADDR = /^0x[0-9a-f]{40}$/;
const URL_RE = /^(https:\/\/|ipfs:\/\/)[^\s<>"'`\\]{1,290}$/;
/** Letters that can make text look like something else: controls, bidi overrides, zero-width marks. */
const SNEAKY = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u2028\u2029]/;
const SNEAKY_LONG = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u2028\u2029]/; // newlines and tabs allowed

const pct = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 100 && Number(x.toFixed(2)) === x;

/** Why a plan is not valid (shape and limits), or undefined. The same rules hold for the creator's form and a card. */
export function planError(x: unknown): string | undefined {
  if (!isObj(x) || !onlyKeys(x, ['v', 'wallet', 'name', 'ticker', 'image', 'links', 'supply', 'share', 'lock', 'fees', 'promises'])) return 'unexpected fields';
  if (x.v !== 1) return 'unknown plan version';
  if (typeof x.wallet !== 'string' || !ADDR.test(x.wallet)) return 'the wallet must be an address (0x and 40 lowercase hex characters)';
  if (typeof x.name !== 'string' || !x.name.trim() || x.name.length > LIMITS.name || SNEAKY.test(x.name) || x.name !== x.name.trim()) return `the name must be 1 to ${LIMITS.name} plain characters`;
  if (typeof x.ticker !== 'string' || !/^[A-Za-z0-9]{1,16}$/.test(x.ticker)) return 'the ticker must be 1 to 16 letters or digits';
  if (x.image !== undefined && (typeof x.image !== 'string' || !URL_RE.test(x.image))) return 'the picture must be one https:// or ipfs:// address';
  if (!Array.isArray(x.links) || x.links.length > LIMITS.links || !x.links.every((l) => typeof l === 'string' && URL_RE.test(l) && l.startsWith('https://'))) return `links must be up to ${LIMITS.links} https:// addresses`;
  if (new Set(x.links).size !== x.links.length) return 'a link is listed twice';
  if (x.supply !== undefined && (typeof x.supply !== 'string' || !/^[1-9][0-9]{0,29}$/.test(x.supply))) return 'the supply must be a whole number';
  const s = x.share;
  if (!isObj(s) || !onlyKeys(s, ['percent', 'at']) || !pct(s.percent) || !Array.isArray(s.at) || s.at.length > LIMITS.at || !s.at.every((a) => typeof a === 'string' && ADDR.test(a)) || new Set(s.at).size !== s.at.length) return 'the creator share needs a percent (0 to 100, two decimals at most) and up to 3 addresses';
  if (x.lock !== undefined) {
    const l = x.lock;
    if (!isObj(l) || !onlyKeys(l, ['percent', 'until', 'at']) || !pct(l.percent) || (l.percent as number) <= 0 || typeof l.until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(l.until) || Number.isNaN(Date.parse(l.until + 'T00:00:00Z'))
      || typeof l.at !== 'string' || !ADDR.test(l.at)) return 'the lock needs a percent, an end date (YYYY-MM-DD) and the lock address';
    if ((l.percent as number) > (s.percent as number)) return 'the locked share cannot be larger than the creator share';
  }
  if (typeof x.fees !== 'string' || x.fees.length > LIMITS.fees || SNEAKY_LONG.test(x.fees)) return `fee use must be up to ${LIMITS.fees} plain characters`;
  if (typeof x.promises !== 'string' || x.promises.length > LIMITS.promises || SNEAKY_LONG.test(x.promises)) return `promises must be up to ${LIMITS.promises} plain characters`;
  return undefined;
}

export const planText = (p: Plan) => canonical(p);

// ---------------------------------------------------------------- the fixed instructions and messages

/** The instructions every launch-plan chat starts with. A card is refused unless its first message is exactly this
 *  (after the app's own date and model-name lines). Changing the text needs a new version. */
export const LCARD_SYSTEM = `You help a person plan the launch of a token on Base before they launch it themselves from their own wallet. You never launch, sell, promote or trade anything. You give no price predictions and no advice to buy or sell.

When the user sends a launch plan for review, answer in plain English and keep it short:
1. Risks for buyers in this plan: for example a large creator share, no lock or a short one, fees going to one wallet, the creator being able to change things after launch.
2. Promises that are unclear, cannot be checked, or sound like promised returns or profit. Say what to cut or make precise.
3. Fields that are missing or do not fit together.
Then answer the creator's question, if there is one. Do not rate the token, do not call it safe, and do not say whether it is a good or bad investment.

When the user's message starts with "FINAL launch plan", answer with one line of JSON and nothing else: {"r0_readback":1,"plan":X} where X is the plan object from that message, copied exactly, with the same keys and values.`;

const REVIEW_HEAD = 'Launch plan for review (r0 launch card v1):';
const FINAL_HEAD = 'FINAL launch plan (r0 launch card v1). Answer only with the read-back.';
const Q_HEAD = 'Question from the creator: ';

export function reviewMessage(p: Plan, question = ''): string {
  const q = question.trim().slice(0, LIMITS.question);
  return `${REVIEW_HEAD}\n\n${planText(p)}${q ? `\n\n${Q_HEAD}${q}` : ''}`;
}
export const finalMessage = (p: Plan) => `${FINAL_HEAD}\n\n${planText(p)}`;

function planOf(json: string): Plan | undefined {
  let x: unknown;
  try { x = JSON.parse(json); } catch { return undefined; }
  if (planError(x)) return undefined;
  return canonical(x) === json ? (x as Plan) : undefined; // only the one exact form, so two readers cannot disagree
}

/** A user message of a plan chat: a draft (with the creator's question) or the final plan. */
export function parsePlanMessage(text: string): { kind: 'review' | 'final'; plan: Plan; question?: string } | undefined {
  for (const [kind, head] of [['review', REVIEW_HEAD], ['final', FINAL_HEAD]] as const) {
    if (!text.startsWith(`${head}\n\n`)) continue;
    const rest = text.slice(head.length + 2), nl = rest.indexOf('\n');
    const json = nl < 0 ? rest : rest.slice(0, nl), tail = nl < 0 ? '' : rest.slice(nl);
    const plan = planOf(json);
    if (!plan) return undefined;
    if (kind === 'final') return tail ? undefined : { kind, plan };
    if (!tail) return { kind, plan };
    if (!tail.startsWith(`\n\n${Q_HEAD}`)) return undefined;
    const question = tail.slice(Q_HEAD.length + 2);
    return question && question.length <= LIMITS.question && !SNEAKY_LONG.test(question) ? { kind, plan, question } : undefined;
  }
  return undefined;
}

/** Whether the model's answer is the fixed read-back of exactly this plan. Code fences and spaces around it are allowed. */
export function readbackMatches(answer: string, p: Plan): boolean {
  const t = answer.trim().replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```$/, '').trim();
  if (t.length > 20_000) return false;
  let x: any;
  try { x = JSON.parse(t); } catch { return false; }
  return isObj(x) && onlyKeys(x, ['r0_readback', 'plan']) && x.r0_readback === 1 && canonical(x.plan) === planText(p);
}

/** The system message as receipts record it: the app's date line, maybe its model-name line, then LCARD_SYSTEM. */
export function isLcardSystem(text: string): boolean {
  let t = text.replace(DATE_RE, '');
  t = t.replace(IDENTITY_RE, '');
  return t === LCARD_SYSTEM;
}

// ---------------------------------------------------------------- the card

export interface Sealed { receipt: SharedReceipt; parts: Parts; open: OpenPart[]; reply?: ShareReply }
export interface CardToken { chain: 'base'; address: string; sig: string }
export interface LaunchCard { k: 'r0-lcard'; v: 1; plan: Sealed; reviews: Sealed[]; token?: CardToken }

/** The message the plan's wallet signs (EIP-191) to tie a token to this plan. */
export function signText(token: string, planReceipt: string): string {
  return `r0 launch card\nI made this plan and launched this token.\nToken: ${token.toLowerCase()} on Base\nPlan receipt: ${planReceipt}`;
}

const sealFrom = (r: Receipt, idx: number[]): Sealed => {
  if (!r.salt || !r.content || !r.core.partsHash) throw new Error('This answer has no receipt that lets its messages be shown one by one.');
  const salt = hexToBytes(r.salt), { messages, answer, uses } = r.content;
  const parts = partsOf(salt, messages, answer, uses);
  if (partsHash(parts) !== r.core.partsHash) throw new Error('This receipt does not match its own text.');
  const all = [...messages, { role: 'assistant', content: answer }];
  const { format, core, receiptHash, r0, r0pq } = r;
  return { receipt: { ...(format ? { format } : {}), core, receiptHash, r0, ...(r0pq ? { r0pq } : {}) }, parts, open: idx.map((i) => ({ i, s: partSalt(salt, i), c: all[i].content })) };
};

/** The plan part: the read-back's receipt, opening the instructions, the final plan and the read-back, and with
 *  `review` every draft and review as well. `reviews` are the receipts of the review answers in order. */
export function makeCard(final: Receipt, reviews: Receipt[], o: { review: boolean; reply?: ShareReply }): LaunchCard {
  const n = (final.content?.messages.length ?? 0) + 1;
  const idx = o.review ? [...Array(n).keys()] : [0, n - 2, n - 1];
  const plan = sealFrom(final, idx);
  if (o.reply) plan.reply = o.reply;
  const card: LaunchCard = { k: 'r0-lcard', v: 1, plan, reviews: o.review ? reviews.map((r) => sealFrom(r, [0, r.content!.messages.length - 1, r.content!.messages.length])) : [] };
  return card;
}

export const withToken = (c: LaunchCard, address: string, sig: string): LaunchCard => ({ ...c, token: { chain: 'base', address: address.toLowerCase(), sig } });

/** Strict shape check of a card from outside. */
export function cardError(x: unknown): string | undefined {
  if (!isObj(x) || !onlyKeys(x, ['k', 'v', 'plan', 'reviews', 'token'])) return 'unexpected fields';
  if (x.k !== 'r0-lcard' || x.v !== 1) return 'unknown kind or version';
  if (!isObj(x.plan) || !onlyKeys(x.plan, ['receipt', 'parts', 'open', 'reply'])) return 'no plan';
  const pe = sealedError(x.plan, [3, 2 * MAX_REVIEWS + 3]);
  if (pe) return `plan: ${pe}`;
  if (!Array.isArray(x.reviews) || x.reviews.length > MAX_REVIEWS) return 'too many reviews';
  for (const r of x.reviews) {
    if (!isObj(r) || !onlyKeys(r, ['receipt', 'parts', 'open'])) return 'malformed review';
    const re = sealedError(r, 3);
    if (re) return `review: ${re}`;
  }
  if (x.token !== undefined) {
    const t = x.token;
    if (!isObj(t) || !onlyKeys(t, ['chain', 'address', 'sig']) || t.chain !== 'base' || typeof t.address !== 'string' || !ADDR.test(t.address)
      || typeof t.sig !== 'string' || !/^0x[0-9a-f]{130,2000}$/i.test(t.sig)) return 'malformed token';
  }
  return undefined;
}

export async function encodeCard(c: LaunchCard): Promise<string> {
  const z = await pipe(enc.encode(JSON.stringify(c)), new CompressionStream('deflate-raw'), Infinity);
  return CARD_PREFIX + b64url(z);
}

export class CardError extends Error { constructor(msg: string) { super(msg); } }

export function parseCard(text: string): LaunchCard {
  if (text.length > MAX_FILE_BYTES) throw new CardError('This file is larger than any r0 launch card.');
  let x: unknown;
  try { x = JSON.parse(text); } catch { throw new CardError('This could not be read: it was cut or changed.'); }
  const why = cardError(x);
  if (why) throw new CardError(`This is not a valid r0 launch card (${why}).`);
  return x as LaunchCard;
}

export async function decodeCard(hashOrUrl: string): Promise<LaunchCard> {
  const at = hashOrUrl.indexOf(CARD_PREFIX);
  if (at < 0) throw new CardError('This is not an r0 launch card link.');
  const data = hashOrUrl.slice(at + CARD_PREFIX.length);
  if (data.length > MAX_READ) throw new CardError('This link is longer than any link r0 makes.');
  if (!/^[A-Za-z0-9_-]+$/.test(data)) throw new CardError(data ? 'This link has characters an r0 link never has.' : 'This link is empty after its start: it was cut.');
  let json: Uint8Array;
  try { json = await pipe(b64urlDecode(data), new DecompressionStream('deflate-raw'), MAX_JSON_BYTES); }
  catch (e: any) { throw new CardError(e?.message === 'too large' ? 'This link unpacks to more than any r0 card holds.' : 'This link could not be read: it was cut or changed.'); }
  return parseCard(dec.decode(json));
}

// ---------------------------------------------------------------- offline checks

export interface Round { plan: Plan; question?: string; review: string; model: string; reviewedAt: string }
export interface FieldChange { field: string; from: string; to: string }
export interface Opened {
  plan: Plan;
  /** r0-signed time of the read-back answer: the plan existed then */
  sealedAt: string;
  model: string;
  rounds: Round[];
  /** drafts and reviews left closed by the creator (their number only) */
  closed: number;
  /** what changed from the first draft to the final plan */
  changes: FieldChange[];
}

const BIND = 'The plan shown here is the one recorded in the receipt';
const SYS = "The model got r0's fixed launch-plan instructions and nothing else";
const RB = 'The model read back exactly this plan';
const REV = "Each AI review shown is covered by its own receipt";

/** A sealed part's shown messages against its receipt's message list; the map index -> text if they hold. */
function openedOf(s: Sealed): Map<number, string> | undefined {
  if (partsHash(s.parts) !== s.receipt.core.partsHash) return undefined;
  const m = new Map<number, string>();
  for (const o of s.open) {
    if (partLeaf(o.s, s.parts.roles[o.i], o.c) !== s.parts.leaves[o.i]) return undefined;
    m.set(o.i, o.c);
  }
  return m;
}

/** system, then user/assistant pairs, ending with an answer; only the persona went with it (no documents, notes,
 *  pictures, search or tools that could have steered the model). */
function shapeOk(p: Parts): boolean {
  const r = p.roles, n = r.length;
  if (n < 3 || n % 2 !== 1 || r[0] !== 'system') return false;
  for (let i = 1; i < n; i++) if (r[i] !== (i % 2 ? 'user' : 'assistant')) return false;
  return p.uses.every((u) => u === 'persona');
}

const show = (v: unknown) => (v === undefined ? 'none' : typeof v === 'string' ? v : canonical(v));
export function planChanges(a: Plan, b: Plan): FieldChange[] {
  const keys = ['wallet', 'name', 'ticker', 'image', 'links', 'supply', 'share', 'lock', 'fees', 'promises'] as const;
  return keys.filter((k) => canonical(a[k] ?? null) !== canonical(b[k] ?? null)).map((k) => ({ field: k, from: show(a[k]), to: show(b[k]) }));
}

/** Everything a card proves without the network: the shown messages are the receipt's, the instructions were r0's fixed
 *  ones, the read-back repeats the plan, and each review shown has its own receipt. The plan is returned only if all
 *  of that holds. Receipt signatures, the hardware record and the anchor are checked by the caller (verifyReceipt). */
export function checkCard(c: LaunchCard, by = 'your device'): { checks: Check[]; opened?: Opened } {
  const checks: Check[] = [];
  const fail = (id: string, label: string, detail: string) => { checks.push({ id, label, status: 'fail', detail, by }); return { checks }; };
  const s = c.plan, n = s.parts.roles.length;
  const m = openedOf(s);
  if (!m) return fail('lcard-bind', BIND, 'the shown messages do not match the ones signed into the receipt');
  if (!shapeOk(s.parts)) return fail('lcard-bind', BIND, 'the receipt is not from a launch-plan chat (other messages or attachments went with it)');
  if (![0, n - 2, n - 1].every((i) => m.has(i))) return fail('lcard-bind', BIND, 'the instructions, the final plan or the read-back is not shown');
  const fin = parsePlanMessage(m.get(n - 2)!);
  if (!fin || fin.kind !== 'final') return fail('lcard-bind', BIND, 'the last question is not a final launch plan');
  checks.push({ id: 'lcard-bind', label: BIND, status: 'pass', detail: 'the final plan and the read-back match the receipt', by });
  if (!isLcardSystem(m.get(0)!)) return fail('lcard-system', SYS, 'the instructions to the model are not the fixed launch-plan instructions, so the model may have been told to stay quiet');
  checks.push({ id: 'lcard-system', label: SYS, status: 'pass', detail: 'the first message is the fixed text; no documents, notes, pictures, search or tools went with it', by });
  if (!readbackMatches(m.get(n - 1)!, fin.plan)) return fail('lcard-readback', RB, "the model's answer is not the read-back of this plan");
  checks.push({ id: 'lcard-readback', label: RB, status: 'pass', detail: 'its answer repeats every field of the final plan', by });
  // Drafts and reviews: all of them shown, or none.
  const middle = [...Array(Math.max(0, n - 3)).keys()].map((i) => i + 1);
  const shown = middle.filter((i) => m.has(i));
  const rounds: Round[] = [];
  if (shown.length && shown.length !== middle.length) return fail('lcard-reviews', REV, 'only some of the drafts and reviews are shown');
  if (shown.length) {
    if (c.reviews.length !== middle.length / 2) return fail('lcard-reviews', REV, 'a review shown here has no receipt of its own');
    for (let k = 0; k < middle.length / 2; k++) {
      const q = m.get(1 + 2 * k)!, a = m.get(2 + 2 * k)!, r = c.reviews[k];
      const d = parsePlanMessage(q);
      if (!d || d.kind !== 'review') return fail('lcard-reviews', REV, `draft ${k + 1} is not a launch plan for review`);
      const rm = openedOf(r), rn = r.parts.roles.length;
      if (!rm || rn !== 3 + 2 * k || !shapeOk(r.parts) || !rm.has(0) || !rm.has(rn - 2) || !rm.has(rn - 1)) return fail('lcard-reviews', REV, `review ${k + 1} does not match its own receipt`);
      if (!isLcardSystem(rm.get(0)!)) return fail('lcard-reviews', REV, `review ${k + 1} was made with other instructions`);
      if (rm.get(rn - 2) !== q || rm.get(rn - 1) !== a) return fail('lcard-reviews', REV, `review ${k + 1} says something else in its own receipt`);
      if (r.receipt.core.answeredAt > s.receipt.core.answeredAt) return fail('lcard-reviews', REV, `review ${k + 1} is dated after the final plan`);
      rounds.push({ plan: d.plan, ...(d.question ? { question: d.question } : {}), review: a, model: r.receipt.core.model, reviewedAt: r.receipt.core.answeredAt });
    }
    checks.push({ id: 'lcard-reviews', label: REV, status: 'pass', detail: `${rounds.length} review${rounds.length === 1 ? '' : 's'}, each with the draft it answered`, by });
  } else if (c.reviews.length) return fail('lcard-reviews', REV, 'reviews are attached but not shown in the plan chat');
  const changes = rounds.length ? planChanges(rounds[0].plan, fin.plan) : [];
  return { checks, opened: { plan: fin.plan, sealedAt: s.receipt.core.answeredAt, model: s.receipt.core.model, rounds, closed: shown.length ? 0 : middle.length, changes } };
}

/** The share-shaped view of a sealed part, for the receipt checks and verdict that shared answers already use. */
export function asShare(s: Sealed): SharePayload {
  const last = s.parts.roles.length - 1;
  return { k: 'r0-share', v: 1, mode: 'answer', receipt: s.receipt, parts: s.parts, open: s.open.filter((o) => o.i === last), ...(s.reply ? { reply: s.reply } : {}) };
}
