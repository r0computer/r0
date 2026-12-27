// U-share: one verified answer in a link. The content travels after the # (never sent to any server), compressed.
// The link is hostile input: every field has a fixed shape and size, decompression stops at a byte limit, and the text
// is shown only when the receipt's signatures and the per-message commitment (parts.ts) check out on the viewer's
// device. What the commitment proves: this text is the one the sharer's app recorded when the answer arrived, in a
// receipt r0 signed for an exchange the enclave signed. Not more: the enclave and r0 saw only encrypted bytes.
import { receiptCoreError, type Receipt } from './receipt.ts';
import { isReceipt } from './receiptCheck.ts';
import { partsOf, partsHash, partLeaf, partSalt, validParts, normUses, type Parts, type Use } from './parts.ts';
import { b64url, b64urlDecode, hexToBytes, bytesToHex, enc, dec } from './bytes.ts';
import type { Check } from './types.ts';
import { E2eeSseDecoder, answerKeyOpener, type AnswerKey } from './e2ee.ts';
import { sha256 } from '@noble/hashes/sha2.js';

export type ShareMode = 'answer' | 'qa';
export interface SharedReceipt { format?: 2; core: Receipt['core']; receiptHash: string; r0: Receipt['r0']; r0pq?: Receipt['r0pq'] }
export interface OpenPart { i: number; s: string; c: string }
/** U-share-proof-b: the enclave's reply as the device received it (deflate-raw, base64url) and the one key that opens
 *  it (not the question). Only for NEAR answers, whose enclave signs the hash of exactly these bytes. */
export interface ShareReply { key: AnswerKey; z: string }
export interface SharePayload { k: 'r0-share'; v: 1; mode: ShareMode; receipt: SharedReceipt; parts: Parts; open: OpenPart[]; reply?: ShareReply }

export const LINK_PREFIX = '#/s/';
/** Longest link r0 makes; above it the app offers a file. Links stay well inside what browsers and chat apps keep. */
export const MAX_LINK_CHARS = 32_000;
/** Longest link the page reads (a little room over MAX_LINK_CHARS); anything longer is refused before decoding. */
export const MAX_READ_CHARS = 40_000;
/** Most bytes decompression may produce (a small link can unpack to a lot: stop early). */
export const MAX_JSON_BYTES = 600_000;
/** Largest file the page reads. */
export const MAX_FILE_BYTES = 2_000_000;
const MAX_TEXT = 400_000;
/** Most bytes a shared reply stream may unpack to (about 7,000 tokens; the file limit stops it first). */
export const MAX_REPLY_BYTES = 4_000_000;

/** Why this answer cannot be shared, or undefined. */
export function cannotShare(r: Receipt | undefined): string | undefined {
  if (!r) return 'This answer has no receipt, so a link could not be checked.';
  if (!r.core.partsHash) return 'Answers from before sharing existed (23 December 2026) cannot be shared: their receipt does not let one answer be checked on its own.';
  if (!r.salt || !r.content) return 'This receipt no longer holds the text, so it cannot be shared.';
  return undefined;
}

/** Index of the question an answer replies to (the last user message), or -1. */
export function questionIndex(roles: string[]): number {
  for (let i = roles.length - 2; i >= 0; i--) if (roles[i] === 'user') return i;
  return -1;
}

export function makeShare(r: Receipt, mode: ShareMode): SharePayload {
  const why = cannotShare(r);
  if (why) throw new Error(why);
  const salt = hexToBytes(r.salt!), { messages, answer, uses } = r.content!;
  const parts = partsOf(salt, messages, answer, uses);
  if (partsHash(parts) !== r.core.partsHash) throw new Error('This receipt does not match its own text, so it cannot be shared.');
  const all = [...messages, { role: 'assistant', content: answer }];
  const last = all.length - 1, q = questionIndex(parts.roles);
  if (mode === 'qa' && q < 0) throw new Error('This answer has no question to share with it.');
  const idx = mode === 'qa' ? [q, last] : [last];
  const { format, core, receiptHash, r0, r0pq } = r;
  return { k: 'r0-share', v: 1, mode, receipt: { ...(format ? { format } : {}), core, receiptHash, r0, ...(r0pq ? { r0pq } : {}) }, parts,
    open: idx.map((i) => ({ i, s: partSalt(salt, i), c: all[i].content })) };
}

/** Adds the enclave's reply (raw stream bytes as hashed by the device, and its answer key) to a share. */
export async function withReply(p: SharePayload, stream: Uint8Array, key: AnswerKey): Promise<SharePayload> {
  if (bytesToHex(sha256(stream)) !== p.receipt.core.responseHash) throw new Error('The kept reply does not match this receipt, so it cannot be added.');
  const z = await pipe(stream, new CompressionStream('deflate-raw'), Infinity);
  return { ...p, reply: { key: { v: 4, rk: key.rk, clientPub: key.clientPub, requestNonce: key.requestNonce, path: key.path, stream: key.stream }, z: b64url(z) } };
}

export async function pipe(bytes: Uint8Array, t: CompressionStream | DecompressionStream, max: number): Promise<Uint8Array> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(t as any).getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const out: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel().catch(() => {}); throw new Error('too large'); }
    out.push(value);
  }
  const all = new Uint8Array(n);
  let o = 0;
  for (const c of out) { all.set(c, o); o += c.length; }
  return all;
}

/** The part after the domain: "#/s/" + base64url(deflate-raw(JSON)). */
export async function encodeShare(p: SharePayload): Promise<string> {
  const z = await pipe(enc.encode(JSON.stringify(p)), new CompressionStream('deflate-raw'), Infinity);
  return LINK_PREFIX + b64url(z);
}

export class ShareError extends Error { constructor(msg: string, public kind: 'cut' | 'too-large' | 'bad') { super(msg); } }

/** Reads a link's hash (or the whole link). Never throws anything but ShareError. */
export async function decodeShare(hashOrUrl: string): Promise<SharePayload> {
  const at = hashOrUrl.indexOf(LINK_PREFIX);
  if (at < 0) throw new ShareError('This is not an r0 share link.', 'bad');
  const data = hashOrUrl.slice(at + LINK_PREFIX.length);
  if (data.length > MAX_READ_CHARS) throw new ShareError('This link is longer than any link r0 makes.', 'too-large');
  if (!/^[A-Za-z0-9_-]+$/.test(data)) throw new ShareError(data ? 'This link has characters an r0 share link never has.' : 'This link is empty after its start: it was cut.', data ? 'bad' : 'cut');
  let raw: Uint8Array;
  try { raw = b64urlDecode(data); } catch { throw new ShareError('This link could not be read: it was cut or changed.', 'cut'); }
  let json: Uint8Array;
  try { json = await pipe(raw, new DecompressionStream('deflate-raw'), MAX_JSON_BYTES); }
  catch (e: any) {
    if (e?.message === 'too large') throw new ShareError('This link unpacks to more than any r0 share holds.', 'too-large');
    throw new ShareError('This link could not be read: it was cut or changed.', 'cut');
  }
  return parseShare(dec.decode(json));
}

/** Reads a shared file (the same content as a link, as JSON). */
export function parseShare(text: string): SharePayload {
  if (text.length > MAX_FILE_BYTES) throw new ShareError('This file is larger than any r0 share.', 'too-large');
  let x: unknown;
  try { x = JSON.parse(text); } catch { throw new ShareError('This could not be read: it was cut or changed.', 'cut'); }
  const why = shapeError(x);
  if (why) throw new ShareError(`This is not a valid r0 share (${why}).`, 'bad');
  return x as SharePayload;
}

export const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
export const onlyKeys = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));

/** Strict shape check: nothing that is not part of a share gets through. */
export function shapeError(x: unknown): string | undefined {
  if (!isObj(x) || !onlyKeys(x, ['k', 'v', 'mode', 'receipt', 'parts', 'open', 'reply'])) return 'unexpected fields';
  if (x.k !== 'r0-share' || x.v !== 1) return 'unknown kind or version';
  if (x.mode !== 'answer' && x.mode !== 'qa') return 'unknown mode';
  return sealedError(x, x.mode === 'qa' ? 2 : 1);
}

/** LCARD: the receipt, message list and shown messages of a share (or of a part of a launch card), strictly checked.
 *  `open` is the exact number of shown messages, or [min, max]. Shown indexes must rise without repeats. */
export function sealedError(x: Record<string, unknown>, open: number | [number, number]): string | undefined {
  if (x.reply !== undefined) {
    const y = x.reply, k = isObj(y) ? y.key : undefined;
    if (!isObj(y) || !onlyKeys(y, ['key', 'z']) || typeof y.z !== 'string' || !y.z || y.z.length > MAX_FILE_BYTES || !/^[A-Za-z0-9_-]+$/.test(y.z)
      || !isObj(k) || !onlyKeys(k, ['v', 'rk', 'clientPub', 'requestNonce', 'path', 'stream']) || k.v !== 4 || k.path !== '/v1/chat/completions' || k.stream !== true
      || typeof k.rk !== 'string' || !/^[0-9a-f]{64}$/.test(k.rk) || typeof k.clientPub !== 'string' || !/^[0-9a-f]{64}$/.test(k.clientPub)
      || typeof k.requestNonce !== 'string' || !/^[0-9a-f]{32}$/.test(k.requestNonce)) return 'malformed enclave reply';
  }
  const r = x.receipt;
  if (!isObj(r) || !onlyKeys(r, ['format', 'core', 'receiptHash', 'r0', 'r0pq']) || !isReceipt(r)) return 'no receipt';
  if (r.format !== undefined && r.format !== 2) return 'unknown receipt format';
  if (!/^0x[0-9a-f]{64}$/.test(r.receiptHash) || !onlyKeys(r.r0 as any, ['signer', 'signature']) || r.r0.signer.length > 64
    // r0's receipt key is a plain key: its signature is exactly 65 bytes, so one receipt has one form (SA-lcardfuzz).
    || typeof r.r0.signature !== 'string' || !/^0x[0-9a-f]{130}$/i.test(r.r0.signature)) return 'malformed receipt';
  if (r.r0pq !== undefined) {
    const q = r.r0pq as unknown;
    if (!isObj(q) || !onlyKeys(q, ['alg', 'publicKey', 'signature']) || typeof q.alg !== 'string' || q.alg.length > 40
      || typeof q.publicKey !== 'string' || q.publicKey.length > 8000 || typeof q.signature !== 'string' || q.signature.length > 12000) return 'malformed post-quantum signature';
  }
  const ce = receiptCoreError(r.core);
  if (ce) return `receipt: ${ce}`;
  if (!r.core.partsHash) return 'receipt without a message list';
  if (!validParts(x.parts)) return 'malformed message list';
  const p = x.parts as Parts;
  const [lo, hi] = typeof open === 'number' ? [open, open] : open;
  if (!Array.isArray(x.open) || x.open.length < lo || x.open.length > hi) return 'wrong number of shown messages';
  let total = 0, prev = -1;
  for (const o of x.open) {
    if (!isObj(o) || !onlyKeys(o, ['i', 's', 'c']) || !Number.isSafeInteger(o.i) || (o.i as number) < 0 || (o.i as number) >= p.roles.length
      || typeof o.s !== 'string' || !/^[0-9a-f]{64}$/.test(o.s) || typeof o.c !== 'string') return 'malformed shown message';
    if ((o.i as number) <= prev) return 'shown messages out of order';
    prev = o.i as number;
    total += (o.c as string).length;
  }
  if (total > MAX_TEXT) return 'text too long';
  return undefined;
}

export const BIND_LABEL = 'The text shown here is the text recorded in the receipt';

export interface Opened { question?: string; answer: string; hidden: { system: number; user: number; assistant: number; tool: number }; uses: Use[] }

/** Checks the shown text against the receipt's message list (pure, offline). The text is returned only if it holds. */
export function checkParts(p: SharePayload, by = 'your device'): { check: Check; opened?: Opened } {
  const fail = (detail: string) => ({ check: { id: 'shown', label: BIND_LABEL, status: 'fail' as const, detail, by } });
  if (partsHash(p.parts) !== p.receipt.core.partsHash) return fail('the message list does not match the one signed into the receipt');
  const last = p.parts.roles.length - 1;
  if (p.parts.roles[last] !== 'assistant') return fail('the last message is not an answer');
  const want = p.mode === 'qa' ? [questionIndex(p.parts.roles), last] : [last];
  if (want.some((i) => i < 0) || want.join() !== p.open.map((o) => o.i).join()) return fail(p.mode === 'qa' ? 'the shown messages are not the last question and its answer' : 'the shown message is not the answer');
  for (const o of p.open) if (partLeaf(o.s, p.parts.roles[o.i], o.c) !== p.parts.leaves[o.i]) return fail(o.i === last ? 'the answer text was changed' : 'the question text was changed');
  const hidden = { system: 0, user: 0, assistant: 0, tool: 0 };
  p.parts.roles.forEach((r, i) => { if (!want.includes(i)) hidden[r as keyof typeof hidden]++; });
  const opened: Opened = { answer: p.open.at(-1)!.c, ...(p.mode === 'qa' ? { question: p.open[0].c } : {}), hidden, uses: normUses(p.parts.uses) };
  return { check: { id: 'shown', label: BIND_LABEL, status: 'pass', detail: p.mode === 'qa' ? 'question and answer match the receipt' : 'answer matches the receipt', by }, opened };
}

export const REPLY_LABEL = "The answer was opened from the enclave's signed reply";

/** U-share-proof-b: opens the shared reply with its key alone and compares it with the shown answer. The reply's hash
 *  must be the receipt's responseHash, which the enclave signature covers (shareVerdict requires that signature), so a
 *  pass means the enclave sent these words, not only that the sender's app recorded them. Undefined: no reply shared. */
export async function checkReply(p: SharePayload, by = 'your device'): Promise<Check | undefined> {
  if (!p.reply) return undefined;
  const fail = (detail: string): Check => ({ id: 'reply', label: REPLY_LABEL, status: 'fail', detail, by });
  let bytes: Uint8Array;
  try { bytes = await pipe(b64urlDecode(p.reply.z), new DecompressionStream('deflate-raw'), MAX_REPLY_BYTES); }
  catch (e: any) { return fail(e?.message === 'too large' ? 'the reply unpacks to more than any r0 share holds' : 'the reply could not be read: it was cut or changed'); }
  if (bytesToHex(sha256(bytes)) !== p.receipt.core.responseHash) return fail('the reply is not the one the enclave signed');
  let text = '';
  try {
    const d = new E2eeSseDecoder(answerKeyOpener(p.reply.key));
    for (const j of d.push(dec.decode(bytes))) { const c = j?.choices?.[0]?.delta?.content; if (typeof c === 'string') text += c; }
    if (!d.done) return fail('the reply ends before the enclave said it was complete');
  } catch { return fail('the reply does not open with the key in this share'); }
  if (text !== p.open.at(-1)!.c) return fail("the enclave's reply says something else than the answer shown");
  return { id: 'reply', label: REPLY_LABEL, status: 'pass', detail: 'decrypted here from the bytes the enclave signed; the question stays encrypted', by };
}

export type Verdict = 'verified' | 'partly' | 'demo' | 'failed' | 'unchecked';

/** Whether the shown text may be rendered. `checks` are verifyReceipt's (network included), `cfg` r0's /config as this
 *  device loaded it (undefined: could not be loaded). Anything short of r0's own signing keys, the enclave signature,
 *  the recorded hardware check and the text binding is "failed" (nothing shown); a missing config is "unchecked". */
export function shareVerdict(p: SharePayload, checks: Check[], bind: Check, cfg?: { receiptSigner?: string; receiptPqKeyId?: string; mode?: string }): { verdict: Verdict; why: string } {
  const st = (id: string) => checks.find((c) => c.id === id)?.status;
  if (!cfg?.receiptSigner || !cfg.receiptPqKeyId) return { verdict: 'unchecked', why: "r0's signing keys could not be loaded, so nothing could be checked. Try again in a moment." };
  const fails = checks.filter((c) => c.status === 'fail' && c.id !== 'content' && c.id !== 'reasoning');
  const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  if (bind.status !== 'pass') return { verdict: 'failed', why: `${cap(bind.detail ?? 'the text does not match the receipt')}.` };
  if (fails.length) return { verdict: 'failed', why: `${fails[0].label}: ${fails[0].detail ?? 'failed'}.` };
  if (p.receipt.r0.signer.toLowerCase() !== cfg.receiptSigner.toLowerCase() || st('r0sig') !== 'pass') return { verdict: 'failed', why: "The receipt is not signed by r0's receipt key." };
  if (st('r0pq') !== 'pass') return { verdict: 'failed', why: "The receipt's post-quantum signature is missing or not r0's." };
  if (st('enclave') !== 'pass') return { verdict: 'failed', why: 'The receipt has no valid enclave signature.' };
  if (st('hash') !== 'pass') return { verdict: 'failed', why: 'The receipt fields were changed.' };
  const ck = p.receipt.core.checked;
  if (!ck || st('checked') === undefined) return { verdict: 'failed', why: 'The receipt does not record a hardware check before sending.' };
  if (p.receipt.core.demo || ck.state === 'demo') return cfg.mode === 'demo' ? { verdict: 'demo', why: 'Demo receipt: a simulated enclave on a test server, no hardware guarantees.' } : { verdict: 'failed', why: 'This is a demo receipt from a test server, not from r0.' };
  if (ck.state !== 'verified' || st('checked') !== 'pass') return { verdict: 'partly', why: 'The hardware was partly verified when this was sent (one check gave a warning).' };
  return { verdict: 'verified', why: 'Every check passed on this device.' };
}
