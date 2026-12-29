// PHALA-shield: the Shielded record. Not a Verified receipt: closed models run at the provider and no enclave signs
// there. The forwarder (an enclave of r0's, packages/enclave/src/forwarder.ts) signs, with a key born inside it and
// bound in its quote, that "this text went to the provider and this answer came back, unchanged, at this time".
// It does not prove which model wrote the answer, and the provider read the text; both are said next to it.
//
//   { v: 1, kind: 'r0-shielded-record', at: ISO time (seconds), host: the provider host called, model: the model name
//     as the provider reported it, rid: 32 hex from the device (one per request, so an old record cannot stand for a
//     new question), q: SHA-256(salt || rid || canonical swapped question), a: SHA-256(salt || answer text),
//     compose: the forwarder's compose hash, signKey: Ed25519 public key (hex), tokens: { prompt, completion },
//     sig: Ed25519 signature (hex) over the canonical form }
// The salt (32 random bytes) goes to the device only, inside the sealed answer: q and a reveal nothing without it.
// The record's hash goes into r0's batches on Base, counted apart from receipts.
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { concat, enc, hexToBytes, bytesToHex } from './bytes.ts';
import { leafOf } from './receipt.ts';

export const RECORD_KIND = 'r0-shielded-record' as const;
export interface ShieldRecord {
  v: 1; kind: typeof RECORD_KIND; at: string; host: string; model: string; rid: string; q: string; a: string;
  compose: string; signKey: string; tokens: { prompt: number; completion: number }; sig: string;
}
export type RecordFields = Omit<ShieldRecord, 'v' | 'kind' | 'sig' | 'signKey'>;

/** The bytes signed: a fixed order, so no JSON key order or spacing can change them. */
export function recordBytes(r: Omit<ShieldRecord, 'sig'>): Uint8Array {
  return enc.encode(JSON.stringify(['r0-shielded-record-v1', r.at, r.host, r.model, r.rid, r.q, r.a, r.compose, r.signKey, r.tokens.prompt, r.tokens.completion]));
}
/** The question as hashed: the swapped messages exactly as the forwarder sent them on (role and text only). */
export function questionBytes(messages: { role: string; content: string }[]): Uint8Array {
  return enc.encode(JSON.stringify(messages.map((m) => [m.role, m.content])));
}
export const qHash = (salt: string, rid: string, messages: { role: string; content: string }[]) => bytesToHex(sha256(concat(hexToBytes(salt), hexToBytes(rid), questionBytes(messages))));
export const aHash = (salt: string, answer: string) => bytesToHex(sha256(concat(hexToBytes(salt), enc.encode(answer))));

export function signRecord(f: RecordFields, secretKey: Uint8Array): ShieldRecord {
  const signKey = bytesToHex(ed25519.getPublicKey(secretKey));
  const r = { v: 1 as const, kind: RECORD_KIND, ...f, signKey };
  return { ...r, sig: bytesToHex(ed25519.sign(recordBytes(r), secretKey)) };
}
/** "0x" + 64 hex: the record's hash (like a receipt hash). */
export function recordHash(r: ShieldRecord): string {
  return '0x' + bytesToHex(keccak_256(concat(recordBytes(r), hexToBytes(r.sig))));
}
/** The leaf in r0's batches on Base (the same leaf rule as receipts). */
export const recordLeaf = (r: ShieldRecord) => leafOf(recordHash(r));

export type { RecordCheck } from './shieldRecordWords.ts';
import type { RecordCheck } from './shieldRecordWords.ts';
export interface RecordExpect {
  /** the forwarder key the device checked in its quote (absent on a check of a file: then the compose hash decides) */
  signKey?: string;
  /** compose hashes r0 published (the key log) */
  composes?: string[];
  rid?: string; salt?: string; messages?: { role: string; content: string }[]; answer?: string;
  /** the model the device asked for, by the provider's name */
  model?: string;
}

/** Plain checks of one record. Every check that cannot run without the device's own data is skipped, not passed. */
export function checkRecord(r: ShieldRecord, x: RecordExpect = {}): { ok: boolean; checks: RecordCheck[] } {
  const checks: RecordCheck[] = [];
  const add = (id: string, label: string, status: RecordCheck['status'], detail?: string) => checks.push({ id, label, status, detail });
  const shape = r?.v === 1 && r.kind === RECORD_KIND && [r.rid, r.q, r.a, r.compose].every((h) => /^[0-9a-f]{64}$/.test(h ?? '')) && /^[0-9a-f]{64}$/.test(r.signKey ?? '') && /^[0-9a-f]{128}$/.test(r.sig ?? '')
    && typeof r.host === 'string' && typeof r.model === 'string' && !Number.isNaN(Date.parse(r.at)) && Number.isSafeInteger(r.tokens?.prompt) && Number.isSafeInteger(r.tokens?.completion);
  if (!shape) { add('shape', 'It is a Shielded record', 'fail'); return { ok: false, checks }; }
  let sigOk = false;
  try { sigOk = ed25519.verify(hexToBytes(r.sig), recordBytes(r), hexToBytes(r.signKey)); } catch { sigOk = false; }
  add('signature', "Signed by the forwarder's enclave key", sigOk ? 'pass' : 'fail');
  if (x.signKey !== undefined) add('key', "The key is the one in the forwarder's checked quote", x.signKey === r.signKey ? 'pass' : 'fail');
  if (x.composes !== undefined) add('code', "The forwarder's code is one r0 published", x.composes.includes(r.compose) ? 'pass' : 'fail', `compose ${r.compose.slice(0, 16)}…`);
  if (x.rid !== undefined) add('request', 'The record is for this request (not an older one)', x.rid === r.rid ? 'pass' : 'fail');
  if (x.salt !== undefined && x.messages !== undefined) add('question', 'This text went to the provider', qHash(x.salt, r.rid, x.messages) === r.q ? 'pass' : 'fail');
  if (x.salt !== undefined && x.answer !== undefined) add('answer', 'This answer came back, unchanged', aHash(x.salt, x.answer) === r.a ? 'pass' : 'fail');
  if (x.model !== undefined) add('model', 'The provider reported the model that was asked for', sameModel(x.model, r.model) ? 'pass' : 'fail', `reported "${r.model}"`);
  return { ok: !checks.some((c) => c.status === 'fail'), checks };
}

/** Providers report dated variants ("openai/gpt-5-mini-2026-08-07" for "openai/gpt-5-mini"); anything else differs. */
export function sameModel(asked: string, reported: string): boolean {
  const last = (x: string) => x.toLowerCase().split('/').pop()!;
  const a = last(asked), b = last(reported); // some providers report the name without the maker's prefix
  return a === b || b.startsWith(a + '-20');
}

export { RECORD_SAYS, RECORD_FAILED, RECORD_LIMITS } from './shieldRecordWords.ts';
