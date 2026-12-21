// Item 85: OHTTP key configurations with lifetimes, in the binary format of draft-schinazi-httpbis-ohttp-ext-key-config-00
// (media type application/ohttp-keys-ext-00). Each Key Config:
//   u16 length (of what follows) || key id (1) || KEM id (2) || public key (Npk) || u16 suites length || suites (4 each)
//   || extensions to the end of the config: varint id || varint length || value   (QUIC varints, need not be minimal)
// Extensions 0x00 EXPIRATION and 0x01 NOT_BEFORE hold a varint of UNIX seconds.
// Parsing rules from the draft: skip configs with an unknown KEM, skip unknown extensions, and discard the whole list
// on any encoding error. r0 also treats a repeated extension in one config as an encoding error (the draft is silent).
import { parseKeyConfig, serializeKeyConfig, KEM_X25519, type KeyConfig } from './ohttp.ts';
import { KEM_XWING } from './hpke.ts';
import { concat, bytesToHex } from './bytes.ts';

export const EXT_KEYS_TYPE = 'application/ohttp-keys-ext-00';
export const EXT_EXPIRATION = 0x00, EXT_NOT_BEFORE = 0x01;
const NPK: Record<number, number> = { [KEM_X25519]: 32, [KEM_XWING]: 1216 };
/** Clock-skew leeway (the draft: gateways should allow a few minutes; r0's clients use the same on their side). */
export const SKEW_SECS = 300;

export interface ExtKey {
  /** The same key in the RFC 9458 single-config form (what /config and the key log carry). */
  raw: Uint8Array; config: KeyConfig;
  notBefore?: number; expiration?: number;
}

export function varint(n: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('varint: out of range');
  if (n < 0x40) return Uint8Array.of(n);
  if (n < 0x4000) return Uint8Array.of(0x40 | (n >> 8), n & 0xff);
  if (n < 0x40000000) return Uint8Array.of(0x80 | (n >>> 24), (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  const b = new Uint8Array(8); let x = BigInt(n);
  for (let i = 7; i >= 0; i--) { b[i] = Number(x & 0xffn); x >>= 8n; }
  b[0] |= 0xc0; return b;
}

/** QUIC varint as a BigInt (62-bit ids and lengths are legal; review 85a). */
function readVarint(b: Uint8Array, o: number, end: number): [bigint, number] {
  if (o >= end) throw new Error('ohttp-ext: truncated varint');
  const len = 1 << (b[o] >> 6);
  if (o + len > end) throw new Error('ohttp-ext: truncated varint');
  let v = BigInt(b[o] & 0x3f);
  for (let i = 1; i < len; i++) v = (v << 8n) | BigInt(b[o + i]);
  return [v, o + len];
}
const MAX = BigInt(Number.MAX_SAFE_INTEGER);

/** Serializes RFC 9458 single key configs with their lifetimes (UNIX seconds). */
export function serializeExtKeyConfigList(entries: { config: Uint8Array; notBefore?: number; expiration?: number }[]): Uint8Array {
  return concat(...entries.map((e) => {
    const ext: Uint8Array[] = [];
    if (e.expiration !== undefined) { const v = varint(e.expiration); ext.push(varint(EXT_EXPIRATION), varint(v.length), v); }
    if (e.notBefore !== undefined) { const v = varint(e.notBefore); ext.push(varint(EXT_NOT_BEFORE), varint(v.length), v); }
    const body = concat(e.config, ...ext);
    if (body.length > 0xffff) throw new Error('ohttp-ext: key config too long');
    return concat(Uint8Array.of(body.length >> 8, body.length & 0xff), body);
  }));
}

/** Parses an application/ohttp-keys-ext-00 body by the draft's rules. Throws (whole list discarded) on any encoding error. */
export function parseExtKeyConfigList(b: Uint8Array): ExtKey[] {
  const out: ExtKey[] = [];
  let o = 0;
  while (o < b.length) {
    if (o + 2 > b.length) throw new Error('ohttp-ext: truncated key config length');
    const n = (b[o] << 8) | b[o + 1];
    const start = o + 2, end = start + n;
    if (end > b.length) throw new Error('ohttp-ext: key config runs past the list');
    o = end;
    if (n < 3) throw new Error('ohttp-ext: key config too short');
    const kemId = (b[start + 1] << 8) | b[start + 2];
    const npk = NPK[kemId];
    if (npk === undefined) continue; // unknown KEM: skipped silently (its length tells where the next one starts)
    const sOff = start + 3 + npk;
    if (sOff + 2 > end) throw new Error('ohttp-ext: key config too short');
    const sLen = (b[sOff] << 8) | b[sOff + 1];
    if (sLen < 4 || sLen % 4 || sOff + 2 + sLen > end) throw new Error('ohttp-ext: malformed cipher suites');
    const raw = b.slice(start, sOff + 2 + sLen);
    const k: ExtKey = { raw, config: parseKeyConfig(raw) };
    const seen = new Set<number>();
    let e = sOff + 2 + sLen;
    while (e < end) {
      let id: bigint, len: bigint;
      [id, e] = readVarint(b, e, end);
      [len, e] = readVarint(b, e, end);
      if (len > BigInt(end - e)) throw new Error('ohttp-ext: extension runs past its key config');
      const vEnd = e + Number(len);
      if (id === BigInt(EXT_EXPIRATION) || id === BigInt(EXT_NOT_BEFORE)) {
        const n = Number(id);
        if (seen.has(n)) throw new Error('ohttp-ext: repeated extension');
        seen.add(n);
        const [v, after] = readVarint(b, e, vEnd);
        if (after !== vEnd) throw new Error('ohttp-ext: extension value has extra data');
        if (v > MAX) throw new Error('ohttp-ext: time out of range');
        if (n === EXT_EXPIRATION) k.expiration = Number(v); else k.notBefore = Number(v);
      } // other ids (any size up to 62 bits): skipped
      e = vEnd;
    }
    out.push(k);
  }
  return out;
}

/** Why this key must not be used now, or undefined when it may. */
export function lifetimeProblem(k: ExtKey, nowSecs: number, skew = SKEW_SECS): string | undefined {
  if (k.notBefore !== undefined && nowSecs + skew < k.notBefore) return `relay key ${k.config.keyId} is not valid before ${new Date(k.notBefore * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  if (k.expiration !== undefined && nowSecs - skew >= k.expiration) return `relay key ${k.config.keyId} expired at ${new Date(k.expiration * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  return undefined;
}

/** Review 97b: the longest lifetime r0 promises for a relay key (offered 24 hours, accepted 1 more hour). */
export const MAX_KEY_LIFETIME_SECS = 25 * 3600;

/** Why a key's stated lifetime breaks r0's promise (both ends stated, at most 25 hours plus clock skew), or undefined.
 *  A gateway that stated a longer lifetime could keep a key, and so the window a later key theft opens, longer than
 *  the docs say; the app and `r0 keys` refuse it. */
export function lifetimeTooLong(k: ExtKey, maxSecs = MAX_KEY_LIFETIME_SECS, skew = SKEW_SECS): string | undefined {
  if (k.notBefore === undefined || k.expiration === undefined) return `relay key ${k.config.keyId} has no stated ${k.notBefore === undefined ? 'start' : 'expiry'}, so its lifetime cannot be checked`;
  const span = k.expiration - k.notBefore;
  if (span > maxSecs + skew) return `relay key ${k.config.keyId} is valid for ${Math.round(span / 360) / 10} hours, more than r0's ${maxSecs / 3600}`;
  return undefined;
}

/** The lifetime entry for a key (same bytes), from a hex ext list; throws when the list is malformed or lacks the key. */
export function lifetimeFor(extHex: string, key: KeyConfig | Uint8Array, hexToBytes: (h: string) => Uint8Array): ExtKey {
  const raw = key instanceof Uint8Array ? key : serializeKeyConfig(key);
  const list = parseExtKeyConfigList(hexToBytes(extHex));
  const hit = list.find((k) => bytesToHex(k.raw) === bytesToHex(raw));
  if (!hit) throw new Error(`relay key ${raw[0]} is missing from the gateway's key lifetimes (${EXT_KEYS_TYPE})`);
  return hit;
}

