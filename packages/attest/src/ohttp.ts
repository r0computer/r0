// Oblivious HTTP (RFC 9458) client + server helpers on top of HPKE (@hpke/core, MIT).
// Server helpers are used by the r0 mock enclave and by tests only.
import { CipherSuite, DhkemX25519HkdfSha256, HkdfSha256, Aes128Gcm, Aes256Gcm } from '@hpke/core';
import { Chacha20Poly1305 } from '@hpke/chacha20poly1305';
import { gcm } from '@noble/ciphers/aes.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concat, enc, randomBytes } from './bytes.ts';
import { setupSender, setupReceiver, xwing, dhkemX25519, KEM_XWING, type Kem, type HpkeContext } from './hpke.ts';

export { KEM_XWING };

export const KEM_X25519 = 0x0020;
export const KDF_HKDF_SHA256 = 0x0001;
export const AEAD_AES128GCM = 0x0001, AEAD_AES256GCM = 0x0002, AEAD_CHACHA20 = 0x0003;

export interface KeyConfig { keyId: number; kemId: number; publicKey: Uint8Array; suites: { kdfId: number; aeadId: number }[] }

export function parseKeyConfig(b: Uint8Array): KeyConfig {
  if (b.length < 3) throw new Error('ohttp: key config too short');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const keyId = b[0], kemId = dv.getUint16(1);
  const npk = PK_LEN[kemId];
  if (!npk) throw new Error(`ohttp: unsupported KEM 0x${kemId.toString(16)}`);
  if (b.length < 5 + npk) throw new Error('ohttp: key config too short');
  const publicKey = b.slice(3, 3 + npk);
  const n = dv.getUint16(3 + npk);
  if (n % 4 || 5 + npk + n !== b.length) throw new Error('ohttp: malformed key config');
  const suites = [];
  for (let o = 5 + npk; o < 5 + npk + n; o += 4) suites.push({ kdfId: dv.getUint16(o), aeadId: dv.getUint16(o + 2) });
  return { keyId, kemId, publicKey, suites };
}

const PK_LEN: Record<number, number> = { [KEM_X25519]: 32, [KEM_XWING]: 1216 };
const ENC_LEN: Record<number, number> = { [KEM_X25519]: 32, [KEM_XWING]: 1120 };

/** RFC 9458 section 3.2 (application/ohttp-keys): each key config prefixed by its 2-byte length. */
export function parseKeyConfigList(b: Uint8Array): KeyConfig[] {
  const out: KeyConfig[] = [];
  for (let o = 0; o < b.length;) {
    if (o + 2 > b.length) throw new Error('ohttp: malformed key config list');
    const n = (b[o] << 8) | b[o + 1];
    if (o + 2 + n > b.length) throw new Error('ohttp: malformed key config list');
    try { out.push(parseKeyConfig(b.subarray(o + 2, o + 2 + n))); } catch { /* skip configs for KEMs we do not support */ }
    o += 2 + n;
  }
  return out;
}
export function serializeKeyConfigList(configs: Uint8Array[]): Uint8Array {
  return concat(...configs.map((c) => concat(Uint8Array.of(c.length >> 8, c.length & 0xff), c)));
}
/** Hybrid post-quantum (X-Wing) when offered, else X25519. */
export function pickKeyConfig(list: KeyConfig[]): KeyConfig {
  const k = list.find((c) => c.kemId === KEM_XWING) ?? list.find((c) => c.kemId === KEM_X25519);
  if (!k) throw new Error('ohttp: no supported key config');
  return k;
}

export function serializeKeyConfig(c: KeyConfig): Uint8Array {
  const npk = c.publicKey.length;
  const out = new Uint8Array(5 + npk + c.suites.length * 4);
  const dv = new DataView(out.buffer);
  out[0] = c.keyId; dv.setUint16(1, c.kemId); out.set(c.publicKey, 3); dv.setUint16(3 + npk, c.suites.length * 4);
  c.suites.forEach((s, i) => { dv.setUint16(5 + npk + i * 4, s.kdfId); dv.setUint16(7 + npk + i * 4, s.aeadId); });
  return out;
}

function aeadParams(aeadId: number) {
  if (aeadId === AEAD_AES128GCM) return { Nk: 16, Nn: 12, hpke: new Aes128Gcm(), raw: (k: Uint8Array, n: Uint8Array, aad?: Uint8Array) => gcm(k, n, aad) };
  if (aeadId === AEAD_AES256GCM) return { Nk: 32, Nn: 12, hpke: new Aes256Gcm(), raw: (k: Uint8Array, n: Uint8Array, aad?: Uint8Array) => gcm(k, n, aad) };
  if (aeadId === AEAD_CHACHA20) return { Nk: 32, Nn: 12, hpke: new Chacha20Poly1305(), raw: (k: Uint8Array, n: Uint8Array, aad?: Uint8Array) => chacha20poly1305(k, n, aad) };
  throw new Error(`ohttp: unsupported AEAD 0x${aeadId.toString(16)}`);
}

function suiteFor(aeadId: number) {
  return new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead: aeadParams(aeadId).hpke });
}

function header(keyId: number, kemId: number, kdfId: number, aeadId: number): Uint8Array {
  const h = new Uint8Array(7);
  const dv = new DataView(h.buffer);
  h[0] = keyId; dv.setUint16(1, kemId); dv.setUint16(3, kdfId); dv.setUint16(5, aeadId);
  return h;
}

const LABEL_REQ = 'message/bhttp request', LABEL_RES = 'message/bhttp response';
const LABEL_CREQ = 'message/bhttp chunked request', LABEL_CRES = 'message/bhttp chunked response';
const ab = (u: Uint8Array) => u.slice().buffer as ArrayBuffer;

export interface ClientContext {
  /** Decrypts a complete (non-chunked) encapsulated response. */
  open(encResponse: Uint8Array): Promise<Uint8Array>;
  /** Streaming decryptor for chunked OHTTP responses. */
  chunkedOpener(): ChunkedOpener;
  /** Streaming decryptor for a forward-secret chunked response (message/ohttp-chunked-res-pfs); needs opts.pfs. */
  pfsOpener(): ChunkedOpener;
}

/** draft-schinazi-httpbis-ohttp-pfs-01: BHTTP request header carrying the client's per-request public key. */
export const PFS_HEADER = 'ohttp-pfs';
export const PFS_CHUNKED_RES = 'message/ohttp-chunked-res-pfs';
const PFS_EXPORT = 'OHTTP PFS Request Derivation', PFS_INFO = 'OHTTP PFS Response';
/** Nsecret: the length of the KEM's shared secret (32 for DHKEM(X25519) and for X-Wing). */
const NSECRET: Record<number, number> = { [KEM_X25519]: 32, [KEM_XWING]: 32 };
const kemFor = (kemId: number): Kem => {
  if (kemId === KEM_XWING) return xwing;
  if (kemId === KEM_X25519) return dhkemX25519();
  throw new Error(`ohttp: unsupported KEM 0x${kemId.toString(16)}`);
};

/** A fresh key pair for one request (same KEM as the request), to be sent in the OHTTP-PFS header. Drop sk after use. */
export function pfsKeyPair(kemId: number): { kemId: number; pk: Uint8Array; sk: Uint8Array } {
  const seed = randomBytes(32);
  const k = kemFor(kemId).keypair(seed);
  seed.fill(0); // the seed alone rebuilds the key (review 85a); JS wiping is best effort
  return { kemId, pk: k.pk, sk: k.sk };
}

/** RFC 9651 sf-binary (":base64:"), the OHTTP-PFS header value. */
export const pfsHeaderValue = (pk: Uint8Array) => `:${btoa(String.fromCharCode(...pk))}:`;
export function parsePfsHeader(v: string, kemId: number): Uint8Array {
  const m = /^:([A-Za-z0-9+/]*={0,2}):$/.exec(v.trim());
  if (!m) throw new Error('ohttp: malformed ohttp-pfs header');
  const b = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
  if (b.length !== kemFor(kemId).pkLen) throw new Error('ohttp: ohttp-pfs key has the wrong length');
  return b;
}

const pfsInfo = (hdr: Uint8Array, reqSecret: Uint8Array) => concat(enc.encode(PFS_INFO), Uint8Array.of(0), hdr, reqSecret);

export async function encapsulateRequest(keyConfig: Uint8Array | KeyConfig, request: Uint8Array, opts: { chunked?: boolean; preferAead?: number; /** this request's OHTTP-PFS key pair (pfsKeyPair) */ pfs?: { kemId: number; sk: Uint8Array } } = {}): Promise<{ encRequest: Uint8Array; ctx: ClientContext }> {
  if (opts.pfs && opts.pfs.kemId !== (keyConfig instanceof Uint8Array ? parseKeyConfig(keyConfig) : keyConfig).kemId) throw new Error('ohttp: ohttp-pfs key must use the request KEM');
  const kc = keyConfig instanceof Uint8Array ? parseKeyConfig(keyConfig) : keyConfig;
  const pref = opts.preferAead ?? AEAD_AES128GCM;
  const suite = kc.suites.find((s) => s.kdfId === KDF_HKDF_SHA256 && s.aeadId === pref) ?? kc.suites.find((s) => s.kdfId === KDF_HKDF_SHA256);
  if (!suite) throw new Error('ohttp: no supported cipher suite');
  const hdr = header(kc.keyId, kc.kemId, suite.kdfId, suite.aeadId);
  const info = concat(enc.encode(opts.chunked ? LABEL_CREQ : LABEL_REQ), Uint8Array.of(0), hdr);
  let encap: Uint8Array;
  let seal: (pt: Uint8Array, aad?: Uint8Array) => Promise<Uint8Array>;
  let exportSecret: (label: Uint8Array, L: number) => Promise<Uint8Array>;
  if (kc.kemId === KEM_XWING) {
    const x = setupSender(xwing, suite.aeadId, kc.publicKey, info);
    encap = x.enc;
    seal = async (pt, aad) => x.ctx.seal(pt, aad);
    exportSecret = async (label, L) => x.ctx.export(label, L);
  } else {
    const cs = suiteFor(suite.aeadId);
    const pk = await cs.kem.deserializePublicKey(ab(kc.publicKey));
    const sender = await cs.createSenderContext({ recipientPublicKey: pk, info: ab(info) });
    encap = new Uint8Array(sender.enc);
    seal = async (pt, aad) => new Uint8Array(await sender.seal(ab(pt), aad ? ab(aad) : undefined));
    exportSecret = async (label, L) => new Uint8Array(await sender.export(ab(label), L));
  }
  let body: Uint8Array;
  if (!opts.chunked) body = await seal(request);
  else body = concat(Uint8Array.of(0), await seal(request, enc.encode('final'))); // single final chunk: varint(0) || Seal(aad="final")
  const { Nk, Nn, raw } = aeadParams(suite.aeadId);
  const secretLen = Math.max(Nk, Nn);
  const exportLabel = opts.chunked ? LABEL_CRES : LABEL_RES;
  const secret = await exportSecret(enc.encode(exportLabel), secretLen);
  const pfsSecret = opts.pfs ? await exportSecret(enc.encode(PFS_EXPORT), NSECRET[kc.kemId]) : undefined;
  const keys = (respNonce: Uint8Array) => {
    const prk = extract(sha256, secret, concat(encap, respNonce));
    return { key: expand(sha256, prk, enc.encode('key'), Nk), nonce: expand(sha256, prk, enc.encode('nonce'), Nn) };
  };
  const ctx: ClientContext = {
    async open(encResponse) {
      if (encResponse.length < secretLen + 16) throw new Error('ohttp: response too short');
      const { key, nonce } = keys(encResponse.subarray(0, secretLen));
      return raw(key, nonce).decrypt(encResponse.subarray(secretLen));
    },
    chunkedOpener() {
      return new ChunkedOpener(secretLen, (rn) => counterAead(keys(rn), Nn, raw));
    },
    pfsOpener() {
      const pfs = opts.pfs;
      if (!pfs) throw new Error('ohttp: no ohttp-pfs key for this request');
      const kem = kemFor(kc.kemId);
      return new ChunkedOpener(kem.encLen, (enc2) => {
        // HPKE base mode to the client's per-request key, bound to this request by req_secret.
        let c: HpkeContext;
        try { c = setupReceiver(kem, suite.aeadId, enc2, pfs.sk, pfsInfo(hdr, pfsSecret!)); }
        finally { pfs.sk.fill(0); pfsSecret!.fill(0); } // nothing can open this answer again once the stream is set up (or failed to)
        return (ct: Uint8Array, aad?: Uint8Array) => c.open(ct, aad);
      });
    },
  };
  return { encRequest: concat(hdr, encap, body), ctx };
}

type Opener = (ct: Uint8Array, aad?: Uint8Array) => Uint8Array;
const counterAead = (k: { key: Uint8Array; nonce: Uint8Array }, Nn: number, raw: (k: Uint8Array, n: Uint8Array, aad?: Uint8Array) => { decrypt(c: Uint8Array): Uint8Array }): Opener => {
  let counter = 0;
  return (ct, aad) => {
    const n = k.nonce.slice();
    let c = counter++;
    for (let i = Nn - 1; i >= 0 && c > 0; i--) { n[i] ^= c & 0xff; c = Math.floor(c / 256); }
    return raw(k.key, n, aad).decrypt(ct);
  };
};

/** Incremental decoder for chunked OHTTP responses (draft-ietf-ohai-chunked-ohttp): a fixed-length prefix (the
 *  response nonce, or enc2 for the forward-secret extension), then varint-length chunks, the last one length 0
 *  with aad "final". */
export class ChunkedOpener {
  private buf: Uint8Array = new Uint8Array();
  private open?: Opener;
  done = false;
  /** Size on the wire of every sealed chunk read so far, including the prefix first (what a relay sees). */
  sizes: number[] = [];
  constructor(private prefixLen: number, private setup: (prefix: Uint8Array) => Opener) {}
  /** Feed bytes; returns decrypted plaintext chunks available so far. */
  push(data: Uint8Array, end = false): Uint8Array[] {
    this.buf = concat(this.buf, data);
    const out: Uint8Array[] = [];
    if (!this.open) {
      if (this.buf.length < this.prefixLen) { if (end) throw new Error('ohttp: truncated chunked response'); return out; }
      this.open = this.setup(this.buf.slice(0, this.prefixLen));
      this.buf = this.buf.slice(this.prefixLen);
      this.sizes.push(this.prefixLen);
    }
    for (;;) {
      if (this.done || this.buf.length === 0) break;
      const first = this.buf[0];
      const vlen = 1 << (first >> 6);
      if (this.buf.length < vlen) break;
      let len = first & 0x3f;
      for (let i = 1; i < vlen; i++) len = len * 256 + this.buf[i];
      if (len === 0) {
        if (!end) break; // final chunk runs to end of stream
        const ct = this.buf.slice(vlen);
        this.sizes.push(vlen + ct.length);
        out.push(this.open(ct, enc.encode('final')));
        this.buf = new Uint8Array(); this.done = true;
        break;
      }
      if (this.buf.length < vlen + len) break;
      out.push(this.open(this.buf.slice(vlen, vlen + len)));
      this.sizes.push(vlen + len);
      this.buf = this.buf.slice(vlen + len);
    }
    if (end && !this.done) throw new Error('ohttp: truncated chunked response');
    return out;
  }
}

// ---------------- server side (mock enclave / tests) ----------------

export interface ServerKey { keyId: number; kemId?: number; privateKey?: CryptoKey; secretKey?: Uint8Array; publicKey: Uint8Array; config: Uint8Array }

/** Hybrid post-quantum OHTTP key (X-Wing). Deterministic from a 32-byte seed. */
export function generateXWingServerKey(keyId = 2, seed: Uint8Array = randomBytes(32)): ServerKey {
  const k = xwing.keypair(seed);
  const config = serializeKeyConfig({ keyId, kemId: KEM_XWING, publicKey: k.pk, suites: [{ kdfId: KDF_HKDF_SHA256, aeadId: AEAD_AES128GCM }, { kdfId: KDF_HKDF_SHA256, aeadId: AEAD_CHACHA20 }] });
  return { keyId, kemId: KEM_XWING, secretKey: k.sk, publicKey: k.pk, config };
}

export async function generateServerKey(keyId = 1, seed?: Uint8Array): Promise<ServerKey> {
  const cs = suiteFor(AEAD_AES128GCM);
  const kp = seed ? await cs.kem.deriveKeyPair(ab(seed)) : await cs.kem.generateKeyPair();
  const publicKey = new Uint8Array(await cs.kem.serializePublicKey(kp.publicKey));
  const config = serializeKeyConfig({ keyId, kemId: KEM_X25519, publicKey, suites: [{ kdfId: KDF_HKDF_SHA256, aeadId: AEAD_AES128GCM }, { kdfId: KDF_HKDF_SHA256, aeadId: AEAD_CHACHA20 }] });
  return { keyId, kemId: KEM_X25519, privateKey: kp.privateKey, publicKey, config };
}

export interface ServerContext {
  request: Uint8Array;
  sealResponse(res: Uint8Array): Promise<Uint8Array>;
  chunkedSealer(): Promise<{ first: Uint8Array; chunk(pt: Uint8Array, final?: boolean): Uint8Array }>;
  /** KEM of this request (the OHTTP-PFS key must use the same one). */
  kemId: number;
  /** Forward-secret chunked response (draft-schinazi-httpbis-ohttp-pfs-01) sealed to the client's OHTTP-PFS key:
   *  enc2 first, then varint-length chunks, the last one length 0 with aad "final" (the chunked OHTTP framing). */
  pfsSealer(pkC: Uint8Array): Promise<{ first: Uint8Array; chunk(pt: Uint8Array, final?: boolean): Uint8Array }>;
}

const varint = (n: number) => (n < 0x40 ? Uint8Array.of(n) : n < 0x4000 ? Uint8Array.of(0x40 | (n >> 8), n & 0xff) : Uint8Array.of(0x80 | (n >>> 24), (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff));

/** Opens a request for one of the given keys (selected by key id and KEM in the request header). */
export async function decapsulateRequest(keyOrKeys: ServerKey | ServerKey[], encRequest: Uint8Array, chunked = false): Promise<ServerContext> {
  const dv = new DataView(encRequest.buffer, encRequest.byteOffset, encRequest.byteLength);
  if (encRequest.length < 7) throw new Error('ohttp: request too short');
  const keyId = encRequest[0], kemId = dv.getUint16(1), kdfId = dv.getUint16(3), aeadId = dv.getUint16(5);
  const key = (Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys]).find((k) => k.keyId === keyId && (k.kemId ?? KEM_X25519) === kemId);
  if (!key || kdfId !== KDF_HKDF_SHA256) throw new Error('ohttp: unknown key or suite');
  const nenc = ENC_LEN[kemId];
  if (encRequest.length < 7 + nenc + 16) throw new Error('ohttp: request too short');
  aeadParams(aeadId); // throws on an unsupported AEAD
  const hdr = encRequest.slice(0, 7), encap = encRequest.slice(7, 7 + nenc);
  let ct = encRequest.slice(7 + nenc);
  const info = concat(enc.encode(chunked ? LABEL_CREQ : LABEL_REQ), Uint8Array.of(0), hdr);
  let open: (c: Uint8Array, aad?: Uint8Array) => Promise<Uint8Array>;
  let exportSecret: (label: Uint8Array, L: number) => Promise<Uint8Array>;
  if (kemId === KEM_XWING) {
    const rc = setupReceiver(xwing, aeadId, encap, key.secretKey!, info);
    open = async (c, aad) => rc.open(c, aad);
    exportSecret = async (label, L) => rc.export(label, L);
  } else {
    const cs = suiteFor(aeadId);
    const rc = await cs.createRecipientContext({ recipientKey: key.privateKey!, enc: ab(encap), info: ab(info) });
    open = async (c, aad) => new Uint8Array(await rc.open(ab(c), aad ? ab(aad) : undefined));
    exportSecret = async (label, L) => new Uint8Array(await rc.export(ab(label), L));
  }
  let request: Uint8Array;
  if (!chunked) request = await open(ct);
  else {
    if (ct[0] !== 0) throw new Error('ohttp: only single-chunk requests are supported');
    ct = ct.slice(1);
    request = await open(ct, enc.encode('final'));
  }
  const { Nk, Nn, raw } = aeadParams(aeadId);
  const secretLen = Math.max(Nk, Nn);
  const secret = await exportSecret(enc.encode(chunked ? LABEL_CRES : LABEL_RES), secretLen);
  const keys = (respNonce: Uint8Array) => {
    const prk = extract(sha256, secret, concat(encap, respNonce));
    return { key: expand(sha256, prk, enc.encode('key'), Nk), nonce: expand(sha256, prk, enc.encode('nonce'), Nn) };
  };
  return {
    request,
    kemId,
    async pfsSealer(pkC) {
      const kem = kemFor(kemId);
      if (pkC.length !== kem.pkLen) throw new Error('ohttp: ohttp-pfs key has the wrong length');
      const rs = await exportSecret(enc.encode(PFS_EXPORT), NSECRET[kemId]);
      const x = setupSender(kem, aeadId, pkC, pfsInfo(hdr, rs));
      return {
        first: x.enc,
        chunk(pt, final = false) {
          if (final) return concat(Uint8Array.of(0), x.ctx.seal(pt, enc.encode('final')));
          const c = x.ctx.seal(pt);
          return concat(varint(c.length), c);
        },
      };
    },
    async sealResponse(res) {
      const rn = randomBytes(secretLen);
      const { key: k, nonce } = keys(rn);
      return concat(rn, raw(k, nonce).encrypt(res));
    },
    async chunkedSealer() {
      const rn = randomBytes(secretLen);
      const k = keys(rn);
      let counter = 0;
      const nonce = () => { const n = k.nonce.slice(); let c = counter++; for (let i = Nn - 1; i >= 0 && c > 0; i--) { n[i] ^= c & 0xff; c = Math.floor(c / 256); } return n; };
      return {
        first: rn,
        chunk(pt, final = false) {
          if (final) return concat(Uint8Array.of(0), raw(k.key, nonce(), enc.encode('final')).encrypt(pt));
          const c = raw(k.key, nonce()).encrypt(pt);
          return concat(varint(c.length), c);
        },
      };
    },
  };
}
