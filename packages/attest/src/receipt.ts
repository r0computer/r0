import type { PqSig } from './pqsig.ts';
// Answer receipts: what the browser builds, what r0 signs, and how anyone verifies them.
// Privacy: the receipt only carries a *salted* hash of prompt+answer; the salt stays in the user's file.
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes, enc, concat, randomBytes } from './bytes.ts';

export interface EnclaveSig { text: string; signature: string; signing_key: string; algo: 'ed25519' }

export interface ReceiptCore {
  v: 1;
  kind: 'r0-answer-receipt';
  provider: string;
  model: string;
  measurement: string;      // identity measurement of the attested enclave
  quoteHash: string;        // sha256 of the TDX quote that was verified
  e2eeKey: string;          // enclave key the prompt was encrypted to
  verifiedAt: string;       // when the browser verified the attestation
  answeredAt: string;
  chatId: string;
  contentHash: string;      // sha256(salt || canonical(messages, answer))
  reasoningHash?: string;   // sha256(salt || canonical({reasoning})), only when the model sent reasoning (item 76)
  partsHash?: string;       // U-share: commitment to each message on its own (parts.ts), so one answer can be shown alone
  requestHash: string;      // sha256 of the encrypted request body (as signed by the enclave)
  responseHash: string;     // sha256 of the encrypted response body
  enclaveSig?: EnclaveSig;  // provider TEE signature over model:requestHash:responseHash
  demo: boolean;
  checked?: CheckedState;   // what the browser checked before sending (absent on older receipts)
}

/** What the browser had checked when it sent the prompt. Part of the signed core, so a receipt later shows the state
 *  the browser accepted: the overall result, each check's outcome, the key log head it saw and the inference software. */
export interface CheckedState {
  state: 'verified' | 'degraded' | 'demo';
  checks: string;                          // "id:status,id:status" (ids sanitised, at most 40)
  keyLog?: { size: number; root: string };  // r0 key log head the browser accepted
  engine?: string;                          // inference software named in the attested data
}

const CHECKS_RE = /^(?:[a-z0-9-]{1,20}:(?:pass|warn|skip|fail)(?:,(?!$)|$)){1,40}$/;
const ENGINE_RE = /^[\x20-\x7e\u2026]{1,300}$/;

/** Strict shape check, so a receipt can never be used to carry free text. */
const NAME_RE = /^[0-9A-Za-z:._+\/@-]{1,128}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const TIME_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/;
const CORE_FIELDS: Record<string, (v: unknown) => boolean> = {
  v: (v) => v === 1,
  kind: (v) => v === 'r0-answer-receipt',
  provider: (v) => typeof v === 'string' && NAME_RE.test(v),
  model: (v) => typeof v === 'string' && NAME_RE.test(v),
  measurement: (v) => typeof v === 'string' && /^[0-9A-Za-z:._+\/=-]{0,256}$/.test(v),
  quoteHash: (v) => typeof v === 'string' && /^(?:[0-9a-f]{64})?$/.test(v),
  e2eeKey: (v) => typeof v === 'string' && /^(?:0x)?[0-9a-fA-F]{0,4096}$/.test(v),
  verifiedAt: (v) => typeof v === 'string' && TIME_RE.test(v),
  answeredAt: (v) => typeof v === 'string' && TIME_RE.test(v),
  chatId: (v) => typeof v === 'string' && /^[0-9A-Za-z:._-]{0,128}$/.test(v),
  contentHash: (v) => typeof v === 'string' && HEX64_RE.test(v),
  requestHash: (v) => typeof v === 'string' && /^(?:[0-9a-f]{64})?$/.test(v),
  responseHash: (v) => typeof v === 'string' && /^(?:[0-9a-f]{64})?$/.test(v),
  demo: (v) => typeof v === 'boolean',
};

/** Why a receipt core cannot be signed (undefined when it can). A receipt must never carry content, so every field has
 *  a fixed type and format: names, hashes, keys and times only. An enclave signature must verify against the core. */
export function receiptCoreError(x: unknown): string | undefined {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return 'bad receipt';
  const c = x as Record<string, unknown>;
  for (const k of Object.keys(c)) if (!Object.hasOwn(CORE_FIELDS, k) && k !== 'enclaveSig' && k !== 'checked' && k !== 'reasoningHash' && k !== 'partsHash') return 'unexpected field';
  if (c.reasoningHash !== undefined && (typeof c.reasoningHash !== 'string' || !HEX64_RE.test(c.reasoningHash))) return 'bad field reasoningHash';
  if (c.partsHash !== undefined && (typeof c.partsHash !== 'string' || !HEX64_RE.test(c.partsHash))) return 'bad field partsHash';
  for (const [k, ok] of Object.entries(CORE_FIELDS)) if (!ok(c[k])) return `bad field ${k}`;
  if (c.checked !== undefined && !validChecked(c.checked)) return 'bad checked field';
  if (c.enclaveSig !== undefined) {
    const s = c.enclaveSig as Record<string, unknown>;
    if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).sort().join() !== 'algo,signature,signing_key,text'
      || s.algo !== 'ed25519' || ![s.text, s.signature, s.signing_key].every((v) => typeof v === 'string' && v.length <= 512)
      || !verifyEnclaveSig(c as unknown as ReceiptCore)) return 'bad enclave signature';
  }
  return undefined;
}

export function validChecked(x: unknown): x is CheckedState {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const c = x as Record<string, unknown>;
  if (Object.keys(c).some((k) => !['state', 'checks', 'keyLog', 'engine'].includes(k))) return false;
  if (!['verified', 'degraded', 'demo'].includes(c.state as string)) return false;
  if (typeof c.checks !== 'string' || !CHECKS_RE.test(c.checks)) return false;
  if (c.keyLog !== undefined) {
    const k = c.keyLog as Record<string, unknown>;
    if (!k || typeof k !== 'object' || Object.keys(k).length !== 2 || !Number.isSafeInteger(k.size) || (k.size as number) < 1 || typeof k.root !== 'string' || !/^[0-9a-f]{64}$/.test(k.root)) return false;
  }
  if (c.engine !== undefined && (typeof c.engine !== 'string' || !ENGINE_RE.test(c.engine))) return false;
  return true;
}

/** Builds the record from a verification result. Returns undefined for a failed verification (nothing is sent then). */
export function checkedFrom(state: string, checks: { id: string; status: string }[], keyLog?: { size: number; root: string }, engine?: string): CheckedState | undefined {
  if (state !== 'verified' && state !== 'degraded' && state !== 'demo') return undefined;
  const list = checks.slice(0, 40).map((c) => `${(c.id.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 20) || 'check')}:${c.status}`)
    .filter((x) => /:(pass|warn|skip|fail)$/.test(x));
  if (!list.length) return undefined;
  const eng = engine?.replace(/[^\x20-\x7e\u2026]/g, '?').slice(0, 300);
  const out: CheckedState = { state, checks: list.join(','), ...(keyLog && keyLog.size >= 1 && /^[0-9a-f]{64}$/.test(keyLog.root) ? { keyLog: { size: keyLog.size, root: keyLog.root } } : {}), ...(eng ? { engine: eng } : {}) };
  return validChecked(out) ? out : undefined;
}

/** Splits the checks string back into outcomes. */
export function parseCheckedList(s: string): { id: string; status: 'pass' | 'warn' | 'skip' | 'fail' }[] {
  return s.split(',').filter(Boolean).map((x) => { const [id, status] = x.split(':'); return { id, status: status as any }; });
}

export interface ReceiptProof { v: 1; chainId: number; contract: string; root: string; proof: string[]; batch?: number; block?: number; tx?: string }

export interface Receipt {
  core: ReceiptCore;
  receiptHash: string;      // keccak256(canonical(core)) -> Merkle leaf input
  r0: { signer: string; signature: string };   // EIP-191 personal_sign over receiptHash by the r0 receipt key
  r0pq?: PqSig;                                 // ML-DSA-65 over receiptHash (post-quantum; absent on older receipts)
  /** 2: made since receipt files can carry their proof (X2, 2026-12-21); absent on older receipts. Not signed. */
  format?: 2;
  /** The path from this receipt to its batch on Base Sepolia, added once the batch is anchored. Not signed and not
   *  trusted: every check walks it again and reads the root from the contract. */
  anchor?: ReceiptProof;
  // private part, never sent to r0:
  salt?: string;
  /** uses: what went with the question (parts.ts USES); part of partsHash, not of contentHash. */
  content?: { messages: { role: string; content: string }[]; answer: string; reasoning?: string; uses?: string[] };
}

export function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter((k) => (v as any)[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonical((v as any)[k])).join(',') + '}';
  return JSON.stringify(v);
}

export function contentHash(salt: Uint8Array, messages: { role: string; content: string }[], answer: string): string {
  return bytesToHex(sha256(concat(salt, enc.encode(canonical({ messages, answer })))));
}

/** Item 76: the model's reasoning, hashed with the same salt but its own encoding, so the receipt covers what the app
 *  shows above the answer. A different shape than contentHash's input, so one can never stand in for the other. */
export function reasoningHash(salt: Uint8Array, reasoning: string): string {
  return bytesToHex(sha256(concat(salt, enc.encode(canonical({ reasoning })))));
}
export function newSalt(): Uint8Array { return randomBytes(32); }

export function receiptHash(core: ReceiptCore): string {
  return '0x' + bytesToHex(keccak_256(enc.encode(canonical(core))));
}

/** Merkle leaf (OpenZeppelin style double hash) */
export function leafOf(receiptHashHex: string): string {
  return '0x' + bytesToHex(keccak_256(keccak_256(hexToBytes(receiptHashHex))));
}

export function hashPair(a: string, b: string): string {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()].sort();
  return '0x' + bytesToHex(keccak_256(concat(hexToBytes(x), hexToBytes(y))));
}

export function verifyProof(leaf: string, proof: string[], root: string): boolean {
  let h = leaf;
  for (const p of proof) h = hashPair(h, p);
  return h.toLowerCase() === root.toLowerCase();
}

export function verifyEnclaveSig(core: ReceiptCore): boolean {
  const s = core.enclaveSig;
  if (!s) return false;
  if (s.text !== `${core.model}:${core.requestHash}:${core.responseHash}`) return false;
  if (s.signing_key.toLowerCase() !== core.e2eeKey.toLowerCase()) return false;
  try { return ed25519.verify(hexToBytes(s.signature), enc.encode(s.text), hexToBytes(s.signing_key)); } catch { return false; }
}
