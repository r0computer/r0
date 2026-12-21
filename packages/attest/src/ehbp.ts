// Encrypted HTTP Body Protocol: the request/response body encryption the second inference provider's enclaves speak.
// Headers stay in the clear for routing; bodies are sealed end to end to an HPKE key that the enclave's attestation
// endorses. r0 implements it on its own HPKE key schedule (hpke.ts) and prefers the hybrid post-quantum KEM
// (X-Wing: X25519 + ML-KEM-768), so this layer holds even against a future quantum computer.
//
// Request:  enc, ctx = SetupBaseS(pk, "ehbp request"); body = frames of ctx.Seal(chunk); header Ehbp-Encapsulated-Key = hex(enc)
// Response: secret = ctx.Export("ehbp response", 32); prk = HKDF-Extract(enc || response_nonce, secret)
//           key = Expand(prk, "key", 32); nonce = Expand(prk, "nonce", 12); frame i sealed with nonce XOR i (AES-256-GCM)
// Frames:   4-byte big-endian length || ciphertext. Zero-length frames are skipped and do not advance the sequence.
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { gcm } from '@noble/ciphers/aes.js';
import { setupSender, setupReceiver, xwing, dhkemX25519, KEM_XWING, KEM_DHKEM_X25519, type Kem, type HpkeContext } from './hpke.ts';
import { concat, enc, hexToBytes, bytesToHex, randomBytes } from './bytes.ts';

export const AEAD_AES256GCM = 0x0002;
export const MAX_FRAME = 64 * 1024 * 1024;
const CHUNK = 16 * 1024;
const INFO = enc.encode('ehbp request');
const EXPORT_LABEL = enc.encode('ehbp response');

export class EhbpError extends Error { constructor(public code: string, msg: string) { super(msg); } }

export function kemFor(id: number): Kem {
  if (id === KEM_XWING) return xwing;
  if (id === KEM_DHKEM_X25519) return dhkemX25519();
  throw new EhbpError('UNSUPPORTED_SUITE', `unsupported KEM 0x${id.toString(16)}`);
}

/** Response key material (SPEC 4.4.1). */
export function deriveResponseKeys(exported: Uint8Array, requestEnc: Uint8Array, responseNonce: Uint8Array): { key: Uint8Array; nonceBase: Uint8Array } {
  if (exported.length !== 32) throw new EhbpError('INVALID_SECRET', 'exported secret must be 32 bytes');
  if (responseNonce.length !== 32) throw new EhbpError('INVALID_RESPONSE_NONCE', 'response nonce must be 32 bytes');
  if (requestEnc.length !== 32 && requestEnc.length !== xwing.encLen) throw new EhbpError('INVALID_ENCAPSULATED_KEY', 'request enc has the wrong length');
  const prk = extract(sha256, exported, concat(requestEnc, responseNonce));
  return { key: expand(sha256, prk, enc.encode('key'), 32), nonceBase: expand(sha256, prk, enc.encode('nonce'), 12) };
}

/** nonce XOR big-endian seq, right-aligned (as HPKE does). */
export function computeNonce(base: Uint8Array, seq: bigint): Uint8Array {
  const n = base.slice();
  for (let i = n.length - 1; i >= 0 && seq > 0n; i--) { n[i] ^= Number(seq & 0xffn); seq >>= 8n; }
  return n;
}

function frame(ct: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + ct.length);
  new DataView(out.buffer).setUint32(0, ct.length);
  out.set(ct, 4);
  return out;
}

/** Streaming frame reader: push bytes, get complete frames; finish() fails on a partial frame. */
export class FrameReader {
  private buf: Uint8Array = new Uint8Array(0);
  push(b: Uint8Array): Uint8Array[] {
    this.buf = this.buf.length ? concat(this.buf, b) : b.slice();
    const out: Uint8Array[] = [];
    for (;;) {
      if (this.buf.length < 4) break;
      const len = new DataView(this.buf.buffer, this.buf.byteOffset).getUint32(0);
      if (len > MAX_FRAME) throw new EhbpError('CHUNK_TOO_LARGE', 'frame larger than 64 MiB');
      if (this.buf.length < 4 + len) break;
      if (len) out.push(this.buf.slice(4, 4 + len));
      this.buf = this.buf.slice(4 + len);
    }
    return out;
  }
  finish() { if (this.buf.length) throw new EhbpError('TRUNCATED_FRAME', 'body ended inside a frame'); }
}

/** Decrypts a response body as it streams. After the first failure it delivers nothing more. */
export class ResponseOpener {
  private reader = new FrameReader();
  private seq = 0n;
  private dead = false;
  private key: Uint8Array; private nonceBase: Uint8Array;
  constructor(exported: Uint8Array, requestEnc: Uint8Array, responseNonce: Uint8Array) {
    ({ key: this.key, nonceBase: this.nonceBase } = deriveResponseKeys(exported, requestEnc, responseNonce));
  }
  push(b: Uint8Array, end = false): Uint8Array[] {
    if (this.dead) throw new EhbpError('DECRYPTION_FAILED', 'response already failed');
    try {
      const out = this.reader.push(b).map((ct) => {
        if (ct.length < 16) throw new EhbpError('DECRYPTION_FAILED', 'frame shorter than the tag');
        return gcm(this.key, computeNonce(this.nonceBase, this.seq++)).decrypt(ct);
      });
      if (end) this.reader.finish();
      return out;
    } catch (e: any) {
      this.dead = true;
      throw e instanceof EhbpError ? e : new EhbpError('DECRYPTION_FAILED', 'response frame did not authenticate');
    }
  }
}

export interface SealedRequest {
  /** Value of the Ehbp-Encapsulated-Key header. */
  encHex: string;
  body: Uint8Array;
  /** Opens the response given its Ehbp-Response-Nonce header. */
  responseOpener(nonceHex: string | null | undefined): ResponseOpener;
}

/** Seals a request body to the enclave key (kemId: X-Wing preferred). */
export function sealRequest(kemId: number, publicKey: Uint8Array, plaintext: Uint8Array): SealedRequest {
  const kem = kemFor(kemId);
  if (publicKey.length !== kem.pkLen) throw new EhbpError('INVALID_KEY_CONFIG', 'public key has the wrong length');
  const { enc: e, ctx } = setupSender(kem, AEAD_AES256GCM, publicKey, INFO);
  const frames: Uint8Array[] = [];
  for (let o = 0; o < plaintext.length; o += CHUNK) frames.push(frame(ctx.seal(plaintext.subarray(o, o + CHUNK))));
  const exported = ctx.export(EXPORT_LABEL, 32);
  return {
    encHex: bytesToHex(e),
    body: concat(...frames),
    responseOpener(nonceHex) {
      if (!nonceHex || !/^[0-9a-f]{64}$/.test(nonceHex)) throw new EhbpError('INVALID_RESPONSE_NONCE', 'missing or malformed Ehbp-Response-Nonce');
      return new ResponseOpener(exported, e, hexToBytes(nonceHex));
    },
  };
}

// ---- server side (used by r0's simulated enclave in demo mode and in tests) ----

export interface OpenedRequest { plaintext: Uint8Array; ctx: HpkeContext; enc: Uint8Array }

export function openRequest(kemId: number, secretKey: Uint8Array, encHex: string, body: Uint8Array): OpenedRequest {
  const kem = kemFor(kemId);
  if (!/^[0-9a-f]+$/.test(encHex) || encHex.length !== kem.encLen * 2) throw new EhbpError('INVALID_ENCAPSULATED_KEY', 'bad Ehbp-Encapsulated-Key');
  const e = hexToBytes(encHex);
  const ctx = setupReceiver(kem, AEAD_AES256GCM, e, secretKey, INFO);
  const r = new FrameReader();
  const parts = r.push(body).map((ct) => ctx.open(ct));
  r.finish();
  return { plaintext: concat(...parts), ctx, enc: e };
}

/** Returns the response nonce header and a sealer for successive response chunks. */
export function responseSealer(req: OpenedRequest): { nonceHex: string; seal(pt: Uint8Array): Uint8Array } {
  const nonce = randomBytes(32);
  const { key, nonceBase } = deriveResponseKeys(req.ctx.export(EXPORT_LABEL, 32), req.enc, nonce);
  let seq = 0n;
  return { nonceHex: bytesToHex(nonce), seal: (pt) => frame(gcm(key, computeNonce(nonceBase, seq++)).encrypt(pt)) };
}
