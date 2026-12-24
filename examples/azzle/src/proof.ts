// Shared parts of the Azzle example: the proof file, the task text, the Azzle receipt hash, and the NEAR E2EE v4
// request/response crypto with a one-time secret the worker keeps (so it can hand over an opening for one request).
// The wire format is the one r0 uses (packages/attest/src/e2ee.ts); it is repeated here because the worker must
// choose the one-time X25519 secret itself, and the verifier must open a request with it.
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, concat, enc, dec, randomBytes, equalBytes } from '../../../packages/attest/src/bytes.ts';
import { padmeLen, type E2eeSession } from '../../../packages/attest/src/e2ee.ts';
import type { Evidence } from '../../../packages/attest/src/evidence.ts';

export const CHAT_PATH = '/v1/chat/completions';
/** The only fields the opened request may hold. No system message, tools, sampling or response format. */
export const REQUEST_FIELDS = ['model', 'messages', 'stream', 'max_tokens', 'reasoning_effort'] as const;

/** The proof a worker hands in next to the work. Everything a verifier needs, offline. */
export interface EnclaveProof {
  kind: 'r0-azzle-proof'; v: 1;
  taskId: string; worker: string; model: string;
  /** the attestation evidence of the check made right before sending (provider report, Intel/AMD collateral, NVIDIA verdict) */
  evidence: Evidence;
  /** base64 of the exact request body bytes sent to the enclave, and of the exact reply bytes (the SSE stream) */
  request: string; reply: string;
  /** the enclave's ed25519 signature over `${model}:${sha256(request)}:${sha256(reply)}` (hex) */
  enclaveSig: { text: string; signature: string; signing_key: string };
  /** one-time X25519 secret of this request and the client public key: opens this request and its reply, nothing else */
  opening: { eph: string; clientPub: string };
  /** the deployed compose files the model-name check reads (SHA-256 hex -> base64); each must match the enclave's signed deploy log */
  composeFiles?: Record<string, string>;
  /** r0's receipt for the answer, without content and salt. Reported, never a reason to accept. */
  r0Receipt?: unknown;
}

/** The text the worker sends: task id and worker address first, so a proof cannot be reused for another task or worker. */
export const taskText = (taskId: string, worker: string, task: string) => `Azzle task ${taskId}\nWorker ${worker.toLowerCase()}\n\n${task}`;

// ---------- Azzle receipt (azzle-receipt-v2) ----------
/** JSON with keys sorted at every level (arrays keep their order), no spaces. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => (v as any)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const keccakHex = (b: Uint8Array) => '0x' + bytesToHex(keccak_256(b));
export const sha256Hex0x = (b: Uint8Array) => '0x' + bytesToHex(sha256(b));
/** receiptHash: keccak256 of the canonical JSON of the receipt without receiptHash. */
export function receiptHashOf(r: Record<string, unknown>): string {
  const { receiptHash: _drop, ...rest } = r;
  return keccakHex(enc.encode(canonicalJson(rest)));
}

// ---------- E2EE v4 ----------
const SUITE_ED25519 = 2;
const u64be = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n); return b; };
const u32be = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
const paddedLen = (n: number, block: number) => Math.ceil(Math.max(padmeLen(n), block) / block) * block;
const requestAad = (clientPub: Uint8Array, path: string, model: string, stream: boolean) =>
  concat(enc.encode('nearai-e2ee-request-v4'), Uint8Array.of(SUITE_ED25519), clientPub, Uint8Array.of(0), enc.encode(path), Uint8Array.of(0), enc.encode(model), Uint8Array.of(0, stream ? 1 : 0));
const responseKey = (shared: Uint8Array, salt: Uint8Array, clientPub: Uint8Array, reqNonce: Uint8Array) =>
  hkdf(sha256, shared, salt, concat(enc.encode('nearai-e2ee-response-key-v4'), Uint8Array.of(SUITE_ED25519), clientPub, Uint8Array.of(0), reqNonce), 32);
const responseAad = (clientPub: Uint8Array, reqNonce: Uint8Array, salt: Uint8Array, path: string, stream: boolean, kind: number, seq: number, final: boolean) =>
  concat(enc.encode('nearai-e2ee-response-v4'), Uint8Array.of(SUITE_ED25519), clientPub, Uint8Array.of(0), reqNonce, Uint8Array.of(0), salt, Uint8Array.of(0),
    enc.encode(path), Uint8Array.of(0, stream ? 1 : 0, 0, kind, 0), u64be(BigInt(seq)), Uint8Array.of(final ? 1 : 0));

function sharedWith(eph: Uint8Array, enclaveKeyHex: string) {
  const pub = hexToBytes(enclaveKeyHex);
  if (pub.length !== 32) throw new Error('the enclave key must be a 32-byte ed25519 key');
  const shared = x25519.getSharedSecret(eph, ed25519.utils.toMontgomery(pub));
  if (shared.every((b) => b === 0)) throw new Error('invalid enclave key');
  return shared;
}

/** Response opener for one request: the key depends on the salt the enclave picks (fixed by the first payload). */
function opener(shared: Uint8Array, clientPub: Uint8Array, reqNonce: Uint8Array, path: string, stream: boolean): Pick<E2eeSession, 'open'> {
  let salt0: Uint8Array | undefined, rk: Uint8Array | undefined;
  return {
    open(hexCt, kind, seq, final) {
      const blob = hexToBytes(hexCt);
      if (blob.length < 16 + 24 + 16) throw new Error('reply piece too short');
      const salt = blob.subarray(0, 16);
      if (salt0 && !equalBytes(salt, salt0)) throw new Error('reply salt changed mid-stream');
      if (!salt0) { salt0 = salt.slice(); rk = responseKey(shared, salt0, clientPub, reqNonce); }
      const fr = xchacha20poly1305(rk!, blob.subarray(16, 40), responseAad(clientPub, reqNonce, salt, path, stream, kind, seq, final)).decrypt(blob.subarray(40));
      const len = new DataView(fr.buffer, fr.byteOffset).getUint32(0);
      if (len === 0 || 4 + len > fr.length || fr.length !== paddedLen(4 + len, 64)) throw new Error('bad reply frame');
      for (let i = 4 + len; i < fr.length; i++) if (fr[i] !== 0) throw new Error('bad reply padding');
      return dec.decode(fr.subarray(4, 4 + len));
    },
  };
}

/** Worker: encrypts a chat request to the attested enclave key, with a one-time secret it keeps as the opening. */
export function sealRequest(enclaveKeyHex: string, payload: { model: string; stream: true; [k: string]: unknown }, nowSecs = Math.floor(Date.now() / 1000), eph = randomBytes(32), /** tests only: other inner JSON text */ rawJson?: string) {
  const clientSecret = randomBytes(32), clientPub = ed25519.getPublicKey(clientSecret);
  const shared = sharedWith(eph, enclaveKeyHex);
  const k = hkdf(sha256, shared, undefined, enc.encode('ed25519_encryption'), 32);
  const json = enc.encode(rawJson ?? JSON.stringify(payload));
  const reqNonce = randomBytes(16);
  const frame = new Uint8Array(paddedLen(29 + json.length, 256));
  frame.set([4], 0); frame.set(u64be(BigInt(nowSecs)), 1); frame.set(reqNonce, 9); frame.set(u32be(json.length), 25); frame.set(json, 29);
  const nonce = randomBytes(24);
  const ct = xchacha20poly1305(k, nonce, requestAad(clientPub, CHAT_PATH, payload.model, true)).encrypt(frame);
  const body = { model: payload.model, stream: true, encrypted_request: bytesToHex(concat(x25519.getPublicKey(eph), nonce, ct)) };
  return {
    bytes: enc.encode(JSON.stringify(body)),
    headers: { 'x-signing-algo': 'ed25519', 'x-client-pub-key': bytesToHex(clientPub), 'x-model-pub-key': enclaveKeyHex.toLowerCase(), 'x-encryption-version': '4', 'x-no-aliasing': 'true', 'content-type': 'application/json' } as Record<string, string>,
    opening: { eph: bytesToHex(eph), clientPub: bytesToHex(clientPub) },
    session: opener(shared, clientPub, reqNonce, CHAT_PATH, true),
  };
}

/** Verifier: opens the request bytes with the opening. Throws unless the one-time secret matches the request and the
 *  request decrypts under the enclave key. Returns the inner JSON, the time the request states, and a reply opener. */
export function openRequest(enclaveKeyHex: string, requestBytes: Uint8Array, o: { eph: string; clientPub: string }) {
  let body: any;
  const outerText = dec.decode(requestBytes);
  try { body = JSON.parse(outerText); } catch { throw new Error('the request is not JSON'); }
  // One reading only: duplicate keys, spaces or escapes could make the provider read another request than the one
  // checked here (JSON.parse keeps the last of two "messages"; another parser may keep the first). The worker writes
  // JSON.stringify output, so its bytes must be exactly that.
  if (JSON.stringify(body) !== outerText) throw new Error('the request body is not in the one canonical form (duplicate keys or extra characters)');
  const keys = Object.keys(body ?? {}).sort().join(',');
  if (keys !== 'encrypted_request,model,stream') throw new Error(`the request body has other fields (${keys})`);
  if (body.stream !== true || typeof body.model !== 'string' || typeof body.encrypted_request !== 'string' || !/^[0-9a-f]+$/i.test(body.encrypted_request)) throw new Error('the request body is malformed');
  const eph = hexToBytes(o.eph), clientPub = hexToBytes(o.clientPub);
  if (eph.length !== 32 || clientPub.length !== 32) throw new Error('the opening is malformed');
  const er = hexToBytes(body.encrypted_request);
  if (er.length < 32 + 24 + 16) throw new Error('the encrypted request is too short');
  if (!equalBytes(x25519.getPublicKey(eph), er.subarray(0, 32))) throw new Error('the opening does not belong to this request (one-time key differs)');
  const shared = sharedWith(eph, enclaveKeyHex);
  const k = hkdf(sha256, shared, undefined, enc.encode('ed25519_encryption'), 32);
  let fr: Uint8Array;
  try { fr = xchacha20poly1305(k, er.subarray(32, 56), requestAad(clientPub, CHAT_PATH, body.model, true)).decrypt(er.subarray(56)); } catch { throw new Error('the request does not open with this opening and the enclave key'); }
  if (fr[0] !== 4 || fr.length < 29) throw new Error('bad request frame');
  const dv = new DataView(fr.buffer, fr.byteOffset);
  const len = dv.getUint32(25);
  if (29 + len > fr.length || fr.length !== paddedLen(29 + len, 256)) throw new Error('bad request frame length');
  for (let i = 29 + len; i < fr.length; i++) if (fr[i] !== 0) throw new Error('bad request padding');
  const reqNonce = fr.slice(9, 25);
  let inner: any;
  const innerText = dec.decode(fr.subarray(29, 29 + len));
  try { inner = JSON.parse(innerText); } catch { throw new Error('the opened request is not JSON'); }
  if (JSON.stringify(inner) !== innerText) throw new Error('the opened request is not in the one canonical form (duplicate keys or extra characters)');
  return { outerModel: body.model as string, inner, statedAt: Number(dv.getBigUint64(1)), session: opener(shared, clientPub, reqNonce, CHAT_PATH, true) };
}

export const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
export const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
export { sha256, bytesToHex, hexToBytes, enc, dec, ed25519 };
