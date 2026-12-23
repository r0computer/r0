// NEAR AI Cloud end-to-end encryption, protocol version 4 (ed25519 suite), re-implemented on @noble.
// Wire format follows @nearai/inference-sdk 0.5.0 (MIT, (c) NEAR AI); interop is tested against that SDK.
//   request:  body {model, stream, encrypted_request: hex(eph_x25519_pub32 || nonce24 || XChaCha20Poly1305(k, frame, aad))}
//             k = HKDF-SHA256(ikm = X25519(eph, toMontgomery(model_ed25519_pub)), salt = none, info = "ed25519_encryption")
//             frame = 0x04 || u64be unix_secs || request_nonce16 || u32be len || inner_json || zero pad (Padme, 256 block)
//             aad = "nearai-e2ee-request-v4" || 0x02 || client_pub32 || 0 || path || 0 || model || 0 || stream(0/1)
//   response: hex(salt16 || nonce24 || XChaCha20Poly1305(rk, frame, aad)), rk = HKDF(shared, salt, "nearai-e2ee-response-key-v4"||2||client_pub||0||request_nonce)
//             frame = u32be len || json || zero pad (Padme, 64 block); stream events kind 2, end kind 3 {"chunk_count":n}, abort kind 4.
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, concat, enc, dec, randomBytes, equalBytes } from './bytes.ts';

const REQ_DOMAIN = 'nearai-e2ee-request-v4', RES_KEY_DOMAIN = 'nearai-e2ee-response-key-v4', RES_DOMAIN = 'nearai-e2ee-response-v4';
const SUITE_ED25519 = 2;
export const KIND_RESPONSE = 1, KIND_EVENT = 2, KIND_END = 3, KIND_ABORT = 4;

export function padmeLen(n: number): number {
  if (n <= 1) return n;
  const e = Math.floor(Math.log2(n));
  const s = Math.floor(Math.log2(e)) + 1;
  const z = e - s;
  if (z <= 0) return n;
  const step = 2 ** z;
  return Math.ceil(n / step) * step;
}
function paddedLen(n: number, block: number) { return Math.ceil(Math.max(padmeLen(n), block) / block) * block; }

const u64be = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n); return b; };
const u32be = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };

function requestAad(clientPub: Uint8Array, path: string, model: string, stream: boolean) {
  return concat(enc.encode(REQ_DOMAIN), Uint8Array.of(SUITE_ED25519), clientPub, Uint8Array.of(0), enc.encode(path), Uint8Array.of(0), enc.encode(model), Uint8Array.of(0, stream ? 1 : 0));
}
function responseKey(shared: Uint8Array, salt: Uint8Array, clientPub: Uint8Array, reqNonce: Uint8Array) {
  return hkdf(sha256, shared, salt, concat(enc.encode(RES_KEY_DOMAIN), Uint8Array.of(SUITE_ED25519), clientPub, Uint8Array.of(0), reqNonce), 32);
}
function responseAad(clientPub: Uint8Array, reqNonce: Uint8Array, salt: Uint8Array, path: string, stream: boolean, kind: number, seq: number, final: boolean) {
  return concat(enc.encode(RES_DOMAIN), Uint8Array.of(SUITE_ED25519), clientPub, Uint8Array.of(0), reqNonce, Uint8Array.of(0), salt, Uint8Array.of(0),
    enc.encode(path), Uint8Array.of(0, stream ? 1 : 0, 0, kind, 0), u64be(BigInt(seq)), Uint8Array.of(final ? 1 : 0));
}

export interface E2eeSession {
  headers: Record<string, string>;
  /** `stream` is present only when the caller set it (NEAR refuses it on non-chat endpoints such as images). */
  body: { model: string; stream?: boolean; encrypted_request: string };
  /** decrypts one response payload (hex) of the given kind/sequence */
  open(hexCt: string, kind: number, seq: number, final: boolean): string;
  requestNonce: Uint8Array;
  /** U-share-proof: what a viewer needs to open this answer's response stream (and nothing that opens the request):
   *  the response key for the salt the enclave chose, the client key and request nonce bound in the AAD. Undefined until
   *  the first response payload arrived. */
  answerKey(): AnswerKey | undefined;
}

export interface AnswerKey { v: 4; rk: string; clientPub: string; requestNonce: string; path: string; stream: boolean }

/** Client: encrypts an OpenAI-style request to the attested model ed25519 key. */
export function encryptRequest(modelEd25519PubHex: string, path: string, payload: { model: string; stream?: boolean; [k: string]: unknown }, nowSecs = Math.floor(Date.now() / 1000)): E2eeSession {
  const modelPub = hexToBytes(modelEd25519PubHex);
  if (modelPub.length !== 32) throw new Error('e2ee: model key must be 32-byte ed25519');
  const modelX = ed25519.utils.toMontgomery(modelPub);
  // Client reply identity: an ed25519 keypair (NEAR binds the client public key in AAD and headers).
  const clientSecret = randomBytes(32);
  const clientPub = ed25519.getPublicKey(clientSecret);
  const eph = randomBytes(32);
  const ephPub = x25519.getPublicKey(eph);
  const shared = x25519.getSharedSecret(eph, modelX);
  if (shared.every((b) => b === 0)) throw new Error('e2ee: invalid model key');
  const k = hkdf(sha256, shared, undefined, enc.encode('ed25519_encryption'), 32);
  const stream = payload.stream === true;
  const json = enc.encode(JSON.stringify(payload));
  const reqNonce = randomBytes(16);
  const frame = new Uint8Array(paddedLen(29 + json.length, 256));
  frame.set([4], 0); frame.set(u64be(BigInt(nowSecs)), 1); frame.set(reqNonce, 9); frame.set(u32be(json.length), 25); frame.set(json, 29);
  const nonce = randomBytes(24);
  const ct = xchacha20poly1305(k, nonce, requestAad(clientPub, path, payload.model, stream)).encrypt(frame);
  let key: AnswerKey | undefined, opener: Pick<E2eeSession, 'open'> | undefined;
  return {
    headers: { 'x-signing-algo': 'ed25519', 'x-client-pub-key': bytesToHex(clientPub), 'x-model-pub-key': modelEd25519PubHex.toLowerCase(), 'x-encryption-version': '4', 'x-no-aliasing': 'true', 'content-type': 'application/json' },
    body: { model: payload.model, ...(payload.stream === undefined ? {} : { stream }), encrypted_request: bytesToHex(concat(ephPub, nonce, ct)) },
    requestNonce: reqNonce,
    answerKey: () => key && { ...key },
    open(hexCt, kind, seq, final) {
      if (!opener) {
        // The enclave picks one salt per answer; the first payload fixes it, and the opener refuses any other.
        const salt = hexToBytes(hexCt.slice(0, 32));
        if (salt.length < 16) throw new Error('e2ee: response too short');
        key = { v: 4, rk: bytesToHex(responseKey(shared, salt, clientPub, reqNonce)), clientPub: bytesToHex(clientPub), requestNonce: bytesToHex(reqNonce), path, stream };
        opener = answerKeyOpener(key);
      }
      return opener.open(hexCt, kind, seq, final);
    },
  };
}

/** U-share-proof: opens response payloads with a revealed answer key alone (no request secret). The salt must be the
 *  same in every payload, as the client requires; the AAD binds client key, request nonce, salt, kind and sequence. */
export function answerKeyOpener(k: AnswerKey): Pick<E2eeSession, 'open'> {
  const rk = hexToBytes(k.rk), clientPub = hexToBytes(k.clientPub), reqNonce = hexToBytes(k.requestNonce);
  if (k.v !== 4 || rk.length !== 32 || clientPub.length !== 32 || reqNonce.length !== 16) throw new Error('e2ee: bad answer key');
  let pinnedSalt: Uint8Array | undefined;
  return {
    open(hexCt, kind, seq, final) {
      const blob = hexToBytes(hexCt);
      if (blob.length < 16 + 24 + 16) throw new Error('e2ee: response too short');
      const salt = blob.subarray(0, 16);
      if (pinnedSalt && !equalBytes(salt, pinnedSalt)) throw new Error('e2ee: response salt changed mid-stream');
      pinnedSalt ??= salt.slice();
      const fr = xchacha20poly1305(rk, blob.subarray(16, 40), responseAad(clientPub, reqNonce, salt, k.path, k.stream, kind, seq, final)).decrypt(blob.subarray(40));
      const len = new DataView(fr.buffer, fr.byteOffset).getUint32(0);
      if (len === 0 || 4 + len > fr.length || fr.length !== paddedLen(4 + len, 64)) throw new Error('e2ee: bad response frame');
      for (let i = 4 + len; i < fr.length; i++) if (fr[i] !== 0) throw new Error('e2ee: bad padding');
      return dec.decode(fr.subarray(4, 4 + len));
    },
  };
}

/** Parses an E2EE v4 SSE stream and yields decrypted OpenAI chunk objects. Throws on any tampering. */
export class E2eeSseDecoder {
  private buf = '';
  private seq = 0;
  private ended = false;
  done = false;
  usage: any;
  id?: string;
  constructor(private s: Pick<E2eeSession, 'open'>) {}
  push(text: string): any[] {
    this.buf += text;
    const out: any[] = [];
    let i;
    while ((i = this.buf.search(/\r?\n\r?\n/)) >= 0) {
      const rec = this.buf.slice(0, i);
      this.buf = this.buf.slice(i).replace(/^\r?\n\r?\n/, '');
      const data = rec.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
      if (!data) { if (/^event:\s*error/m.test(rec)) throw new Error('e2ee: unauthenticated error event'); continue; }
      if (data === '[DONE]') { if (!this.ended) throw new Error('e2ee: stream ended without encrypted_end'); this.done = true; continue; }
      const o = JSON.parse(data);
      if (o.usage) this.usage = o.usage;
      if (typeof o.id === 'string' && !this.id) this.id = o.id;
      if (o.error) throw new Error('provider error: ' + (o.error.message ?? 'unknown'));
      if (this.ended) throw new Error('e2ee: data after end');
      if (typeof o.encrypted_event === 'string') {
        out.push(JSON.parse(this.s.open(o.encrypted_event, KIND_EVENT, this.seq, false)));
        this.seq++;
      } else if (typeof o.encrypted_end === 'string') {
        const e = JSON.parse(this.s.open(o.encrypted_end, KIND_END, this.seq, true));
        if (e.chunk_count !== this.seq) throw new Error('e2ee: chunk count mismatch (truncated stream)');
        this.ended = true;
      } else if (typeof o.encrypted_abort === 'string') {
        const e = JSON.parse(this.s.open(o.encrypted_abort, KIND_ABORT, this.seq, true));
        throw new Error('model aborted: ' + (e.error?.message ?? 'error'));
      } else if (o.usage === undefined) throw new Error('e2ee: unencrypted chunk');
    }
    return out;
  }
}

// ---------------- server side (demo enclave + tests) ----------------

export interface ServerSession {
  payload: any;
  seal(json: object, kind: number, seq: number, final: boolean): string;
}

export function decryptRequest(modelEd25519Secret: Uint8Array, headers: Record<string, string>, body: { model: string; stream?: boolean; encrypted_request: string }, path: string, maxSkewSecs = 600): ServerSession {
  if (headers['x-encryption-version'] !== '4' || headers['x-signing-algo'] !== 'ed25519') throw new Error('e2ee: unsupported version');
  const clientPub = hexToBytes(headers['x-client-pub-key'] ?? '');
  if (clientPub.length !== 32) throw new Error('e2ee: bad client key');
  const blob = hexToBytes(body.encrypted_request);
  const ephPub = blob.subarray(0, 32), nonce = blob.subarray(32, 56), ct = blob.subarray(56);
  const shared = x25519.getSharedSecret(ed25519.utils.toMontgomerySecret(modelEd25519Secret), ephPub);
  const k = hkdf(sha256, shared, undefined, enc.encode('ed25519_encryption'), 32);
  const stream = body.stream === true;
  const fr = xchacha20poly1305(k, nonce, requestAad(clientPub, path, body.model, stream)).decrypt(ct);
  const dv = new DataView(fr.buffer, fr.byteOffset, fr.byteLength);
  if (fr[0] !== 4) throw new Error('e2ee: bad frame version');
  const ts = Number(dv.getBigUint64(1));
  if (Math.abs(ts - Date.now() / 1000) > maxSkewSecs) throw new Error('e2ee: stale request');
  const reqNonce = fr.slice(9, 25);
  const len = dv.getUint32(25);
  const payload = JSON.parse(dec.decode(fr.subarray(29, 29 + len)));
  if (payload.model !== body.model) throw new Error('e2ee: model mismatch');
  const salt = randomBytes(16);
  return {
    payload,
    seal(json, kind, seq, final) {
      const j = enc.encode(JSON.stringify(json));
      const frame = new Uint8Array(paddedLen(4 + j.length, 64));
      frame.set(u32be(j.length), 0); frame.set(j, 4);
      const n = randomBytes(24);
      const rk = responseKey(shared, salt, clientPub, reqNonce);
      return bytesToHex(concat(salt, n, xchacha20poly1305(rk, n, responseAad(clientPub, reqNonce, salt, path, stream, kind, seq, final)).encrypt(frame)));
    },
  };
}
