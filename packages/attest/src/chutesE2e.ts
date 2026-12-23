// P6c: end-to-end encryption to one Chutes model instance (protocol "e2e v1"), reimplemented in r0 from the
// provider's public description and checked against its known-answer vectors (test/fixtures/chutes).
//   key = HKDF-SHA256(ikm = ML-KEM-768 shared secret, salt = kem_ct[0:16], info = label, 32 bytes)
//   request:  gzip(JSON body + "e2e_response_pk") sealed with ChaCha20-Poly1305 (no AAD)
//             wire = kem_ct(1088) || nonce(12) || ciphertext || tag(16); label "e2e-req-v1"
//   response: the same layout, encapsulated to the fresh response key the device sent; label "e2e-resp-v1"
//   stream:   one `{"e2e_init": b64(kem_ct)}` event (label "e2e-stream-v1"), then `{"e2e": b64(nonce||ct||tag)}`
//             events whose plaintext is the instance's own SSE text (not gzipped).
// The stream has no sequence numbers (random chunk nonces, no AAD), so whoever passes it on (the provider's front
// servers, r0's gateway) could drop or reorder whole chunks without this client noticing; a cut is noticed, and no one
// on the path can read or forge a chunk. This client refuses chunks before the init, a second init, a repeated chunk
// nonce and any chunk that does not open, refuses a running token count (usage.completion_tokens inside sealed chunks,
// asked for with stream_options.continuous_usage_stats) that goes backwards (U-chutesorder2: a moved chunk is caught
// when every chunk carries the count; allCounted says whether it did), and calls an answer complete only after the sealed [DONE]
// and a finish reason for every choice. A chunk dropped in the middle is still not caught: chunks hold different
// numbers of tokens, so a gap in the count does not show that one is missing.
import { ml_kem768 } from '@r0computer/post-quantum/ml-kem.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { enc, dec, bytesToHex } from './bytes.ts';
import { gzip, gunzip } from './client.ts';

export const CT_LEN = 1088, PK_LEN = 1184, NONCE_LEN = 12, TAG_LEN = 16;
export const LABEL = { req: 'e2e-req-v1', resp: 'e2e-resp-v1', stream: 'e2e-stream-v1' } as const;
const MAX_PLAIN = 64 * 1024 * 1024;

const b64e = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const b64d = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const cat = (...xs: Uint8Array[]) => { const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of xs) { o.set(x, i); i += x.length; } return o; };

/** HKDF-SHA256 with salt = first 16 bytes of the KEM ciphertext. */
export function deriveKey(sharedSecret: Uint8Array, kemCt: Uint8Array, label: string): Uint8Array {
  return hkdf(sha256, sharedSecret, kemCt.subarray(0, 16), enc.encode(label), 32);
}

export interface SealedRequest { body: Uint8Array; responseSk: Uint8Array }

/** Seals an OpenAI-style request body to the instance's ML-KEM-768 key (standard base64, 1184 bytes). A fresh
 *  response key pair is made for every request; its public half travels inside the sealed body. */
export async function sealChutesRequest(instancePkB64: string, body: Record<string, unknown>, rnd: (n: number) => Uint8Array = randomBytes): Promise<SealedRequest> {
  const pk = b64d(instancePkB64);
  if (pk.length !== PK_LEN) throw new Error('instance key is not an ML-KEM-768 public key');
  const resp = ml_kem768.keygen(rnd(64));
  const { cipherText: kemCt, sharedSecret } = ml_kem768.encapsulate(pk, rnd(32));
  const key = deriveKey(sharedSecret, kemCt, LABEL.req);
  const plain = await gzip(enc.encode(JSON.stringify({ ...body, e2e_response_pk: b64e(resp.publicKey) })));
  const nonce = rnd(NONCE_LEN);
  return { body: cat(kemCt, nonce, chacha20poly1305(key, nonce).encrypt(plain)), responseSk: resp.secretKey };
}

function openBlob(blob: Uint8Array, sk: Uint8Array, label: string): Uint8Array {
  if (blob.length < CT_LEN + NONCE_LEN + TAG_LEN) throw new Error('sealed answer too short');
  const kemCt = blob.subarray(0, CT_LEN);
  const key = deriveKey(ml_kem768.decapsulate(kemCt, sk), kemCt, label);
  return chacha20poly1305(key, blob.subarray(CT_LEN, CT_LEN + NONCE_LEN)).decrypt(blob.subarray(CT_LEN + NONCE_LEN));
}

/** Opens a non-streamed sealed answer: the OpenAI JSON object. Throws if it does not open. */
export async function openChutesResponse(blob: Uint8Array, responseSk: Uint8Array): Promise<any> {
  return JSON.parse(dec.decode(await gunzip(openBlob(blob, responseSk, LABEL.resp), MAX_PLAIN)));
}

/** Also used for the request side in tests (the instance's view). */
export async function openChutesRequest(blob: Uint8Array, instanceSk: Uint8Array): Promise<any> {
  return JSON.parse(dec.decode(await gunzip(openBlob(blob, instanceSk, LABEL.req), MAX_PLAIN)));
}

export type StreamEvent = { kind: 'data'; json: any } | { kind: 'done' } | { kind: 'relay'; text: string };

/** Opens a sealed event stream line by line. Lines are SSE `data:` lines from the relay; only sealed content counts. */
export class ChutesStreamOpener {
  private key?: Uint8Array;
  private seen = new Set<string>();
  private buf = '';
  sealedDone = false;
  private finished = new Map<number, string>();
  private choices = new Set<number>();
  usage: any;
  /** highest sealed usage.completion_tokens so far: a lower one later means chunks were moved */
  private tokens = -1;
  /** U-chutesorder2: once a sealed chunk carried a running count, every later one must (the count is sealed, so no
   *  one on the path can strip it to hide a moved chunk). */
  private counted = false;
  /** Every sealed data chunk so far carried the running count. */
  get allCounted(): boolean { return this.counted && this.uncounted === 0; }
  private uncounted = 0;

  constructor(private responseSk: Uint8Array) {}

  /** One relay SSE line (without the trailing newline). Returns events from sealed content, in order. */
  line(raw: string): StreamEvent[] {
    const l = raw.trim();
    if (!l.startsWith('data:')) return [];
    const payload = l.slice(5).trim();
    if (payload === '[DONE]') return [{ kind: 'relay', text: '[DONE]' }]; // unauthenticated relay marker: not an end
    let j: any;
    try { j = JSON.parse(payload); } catch { return [{ kind: 'relay', text: payload.slice(0, 200) }]; }
    if (typeof j?.e2e_init === 'string') {
      if (this.key) throw new Error('the answer stream started twice');
      const kemCt = b64d(j.e2e_init);
      if (kemCt.length !== CT_LEN) throw new Error('bad stream start');
      this.key = deriveKey(ml_kem768.decapsulate(kemCt, this.responseSk), kemCt, LABEL.stream);
      return [];
    }
    if (typeof j?.e2e === 'string') {
      if (!this.key) throw new Error('sealed chunk before the stream start');
      const c = b64d(j.e2e);
      if (c.length < NONCE_LEN + TAG_LEN) throw new Error('sealed chunk too short');
      const n = bytesToHex(c.subarray(0, NONCE_LEN));
      if (this.seen.has(n)) throw new Error('a sealed chunk was repeated');
      this.seen.add(n);
      const text = dec.decode(chacha20poly1305(this.key, c.subarray(0, NONCE_LEN)).decrypt(c.subarray(NONCE_LEN)));
      return this.sealedText(text);
    }
    // Plain usage, errors or anything else from the relay: not from the enclave, never shown as model output.
    return [{ kind: 'relay', text: payload.slice(0, 200) }];
  }

  /** The instance's own SSE text inside sealed chunks, split on newlines across chunk boundaries. */
  private sealedText(text: string): StreamEvent[] {
    this.buf += text;
    const out: StreamEvent[] = [];
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const l = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!l.startsWith('data:')) continue;
      const p = l.slice(5).trim();
      if (this.sealedDone) throw new Error('sealed content after the end of the answer');
      if (p === '[DONE]') { this.sealedDone = true; out.push({ kind: 'done' }); continue; }
      let j: any;
      try { j = JSON.parse(p); } catch { throw new Error('the enclave sent an unreadable chunk'); }
      for (const ch of Array.isArray(j?.choices) ? j.choices : []) {
        const idx = typeof ch?.index === 'number' ? ch.index : 0;
        this.choices.add(idx);
        if (typeof ch?.finish_reason === 'string' && ch.finish_reason) this.finished.set(idx, ch.finish_reason);
      }
      const t = j?.usage?.completion_tokens;
      if (typeof t === 'number' && Number.isFinite(t)) {
        if (t < this.tokens) throw new Error('sealed chunks arrived out of order');
        this.tokens = t;
        this.counted = true;
      } else if (this.counted) this.uncounted++; // not refused: some instances leave the count out of some chunks (Kimi K3, 2026-12-23)
      if (j?.usage) this.usage = j.usage;
      out.push({ kind: 'data', json: j });
    }
    return out;
  }

  /** Complete only with the sealed [DONE] and a finish reason for every choice seen (at least one). */
  complete(): boolean {
    return this.sealedDone && this.choices.size > 0 && [...this.choices].every((c) => this.finished.has(c));
  }
}
