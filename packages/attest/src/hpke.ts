// HPKE base mode (RFC 9180) with HKDF-SHA256, for KEMs the HPKE library we use does not cover.
// r0 uses it with X-Wing (X25519 + ML-KEM-768, draft-connolly-cfrg-xwing-kem, HPKE KEM id 0x647A) so the
// device -> r0 gateway layer stays confidential even against a future quantum computer, as long as either
// X25519 or ML-KEM-768 holds. A DHKEM(X25519) variant exists only so tests can check this key schedule
// byte-for-byte against the independent HPKE implementation used for the classic suite.
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { gcm } from '@noble/ciphers/aes.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ml_kem768_x25519 } from '@r0computer/post-quantum/hybrid.js';
import { concat, enc, randomBytes } from './bytes.ts';

export const KEM_DHKEM_X25519 = 0x0020;
export const KEM_XWING = 0x647a;
const KDF_HKDF_SHA256 = 0x0001;
const VERSION = enc.encode('HPKE-v1');

const i2osp = (n: number, len: number) => { const b = new Uint8Array(len); for (let i = len - 1; i >= 0; i--) { b[i] = n & 0xff; n = Math.floor(n / 256); } return b; };
const labeledExtract = (suiteId: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) => extract(sha256, concat(VERSION, suiteId, enc.encode(label), ikm), salt);
const labeledExpand = (suiteId: Uint8Array, prk: Uint8Array, label: string, info: Uint8Array, L: number) => expand(sha256, prk, concat(i2osp(L, 2), VERSION, suiteId, enc.encode(label), info), L);

export interface Kem {
  id: number; encLen: number; pkLen: number;
  encap(pk: Uint8Array): { enc: Uint8Array; shared: Uint8Array };
  decap(encap: Uint8Array, sk: Uint8Array): Uint8Array;
  keypair(seed: Uint8Array): { pk: Uint8Array; sk: Uint8Array };
}

export const xwing: Kem = {
  id: KEM_XWING, encLen: 1120, pkLen: 1216,
  encap(pk) { const r = ml_kem768_x25519.encapsulate(pk); return { enc: r.cipherText, shared: r.sharedSecret }; },
  decap(c, sk) { return ml_kem768_x25519.decapsulate(c, sk); },
  keypair(seed) { const k = ml_kem768_x25519.keygen(seed); return { pk: k.publicKey, sk: k.secretKey }; },
};

/** DHKEM(X25519, HKDF-SHA256) per RFC 9180 section 4.1. For cross-checking the key schedule in tests. */
export function dhkemX25519(ephemeral?: () => Uint8Array): Kem {
  const suiteId = concat(enc.encode('KEM'), i2osp(KEM_DHKEM_X25519, 2));
  const shared = (dh: Uint8Array, kemContext: Uint8Array) =>
    labeledExpand(suiteId, labeledExtract(suiteId, new Uint8Array(), 'eae_prk', dh), 'shared_secret', kemContext, 32);
  return {
    id: KEM_DHKEM_X25519, encLen: 32, pkLen: 32,
    encap(pkR) {
      const skE = ephemeral ? ephemeral() : x25519.utils.randomSecretKey();
      const e = x25519.getPublicKey(skE);
      return { enc: e, shared: shared(x25519.getSharedSecret(skE, pkR), concat(e, pkR)) };
    },
    decap(e, skR) { return shared(x25519.getSharedSecret(skR, e), concat(e, x25519.getPublicKey(skR))); },
    keypair(seed) {
      const dkpPrk = labeledExtract(suiteId, new Uint8Array(), 'dkp_prk', seed);
      const sk = labeledExpand(suiteId, dkpPrk, 'sk', new Uint8Array(), 32);
      return { sk, pk: x25519.getPublicKey(sk) };
    },
  };
}

export const AEADS: Record<number, { Nk: number; Nn: number; cipher: (k: Uint8Array, n: Uint8Array, aad?: Uint8Array) => { encrypt(p: Uint8Array): Uint8Array; decrypt(c: Uint8Array): Uint8Array } }> = {
  0x0001: { Nk: 16, Nn: 12, cipher: (k, n, a) => gcm(k, n, a) },
  0x0002: { Nk: 32, Nn: 12, cipher: (k, n, a) => gcm(k, n, a) },
  0x0003: { Nk: 32, Nn: 12, cipher: (k, n, a) => chacha20poly1305(k, n, a) },
};

export interface HpkeContext {
  seal(pt: Uint8Array, aad?: Uint8Array): Uint8Array;
  open(ct: Uint8Array, aad?: Uint8Array): Uint8Array;
  export(context: Uint8Array, L: number): Uint8Array;
}

function keySchedule(kem: Kem, aeadId: number, shared: Uint8Array, info: Uint8Array): HpkeContext {
  const a = AEADS[aeadId];
  if (!a) throw new Error(`hpke: unsupported AEAD 0x${aeadId.toString(16)}`);
  const suiteId = concat(enc.encode('HPKE'), i2osp(kem.id, 2), i2osp(KDF_HKDF_SHA256, 2), i2osp(aeadId, 2));
  const empty = new Uint8Array();
  const ctx = concat(Uint8Array.of(0) /* mode_base */, labeledExtract(suiteId, empty, 'psk_id_hash', empty), labeledExtract(suiteId, empty, 'info_hash', info));
  const secret = labeledExtract(suiteId, shared, 'secret', empty);
  const key = labeledExpand(suiteId, secret, 'key', ctx, a.Nk);
  const baseNonce = labeledExpand(suiteId, secret, 'base_nonce', ctx, a.Nn);
  const exporter = labeledExpand(suiteId, secret, 'exp', ctx, 32);
  let seq = 0;
  const nonce = () => { const n = baseNonce.slice(); const s = i2osp(seq++, a.Nn); for (let i = 0; i < a.Nn; i++) n[i] ^= s[i]; return n; };
  return {
    seal: (pt, aad) => a.cipher(key, nonce(), aad).encrypt(pt),
    open: (ct, aad) => a.cipher(key, nonce(), aad).decrypt(ct),
    export: (context, L) => labeledExpand(suiteId, exporter, 'sec', context, L),
  };
}

export function setupSender(kem: Kem, aeadId: number, pkR: Uint8Array, info: Uint8Array): { enc: Uint8Array; ctx: HpkeContext } {
  if (pkR.length !== kem.pkLen) throw new Error('hpke: bad public key length');
  const { enc: e, shared } = kem.encap(pkR);
  return { enc: e, ctx: keySchedule(kem, aeadId, shared, info) };
}

export function setupReceiver(kem: Kem, aeadId: number, encap: Uint8Array, skR: Uint8Array, info: Uint8Array): HpkeContext {
  if (encap.length !== kem.encLen) throw new Error('hpke: bad encapsulation length');
  return keySchedule(kem, aeadId, kem.decap(encap, skR), info);
}

export { randomBytes };
