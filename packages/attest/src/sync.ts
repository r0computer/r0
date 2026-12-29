// Encrypted sync between a user's devices. r0's server stores opaque records in a mailbox and cannot read them.
//
//   sync code  = 32 random bytes, shown once as text (r0sync-xxxx-...), typed or pasted on the other device
//   keys       = HKDF-SHA256(code, salt "r0-sync-v1", info "id" | "enc" | "auth")
//   mailbox id = hex(id key)[0..32]            the server knows only this id, never the code
//   auth       = hex(auth key)                 bearer secret for the mailbox; the server stores only its SHA-256
//   record key = hex(HMAC-SHA256(enc, name))[0..32]   names like "chat:<id>" are never sent
//   record     = AES-256-GCM(enc, iv, JSON {name, updatedAt, deleted?, data}), AAD "r0-sync-v1|<mailbox>|<key>"
//
// The AAD binds each record to its mailbox and slot, so the server cannot move or swap records. It can withhold
// records or serve an older version (availability, not confidentiality); devices keep the newer copy they have.
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { gcm } from '@noble/ciphers/aes.js';
import { enc, dec, b64url, b64urlDecode, bytesToHex, randomBytes } from './bytes.ts';

export const SYNC_V = 'r0-sync-v1';
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

export interface SyncKeys { id: string; auth: string; enc: Uint8Array }
export interface SyncPlain { name: string; updatedAt: string; deleted?: boolean; data?: unknown }
export interface WireRecord { k: string; v: string; ver?: number }

export function newSyncCode(): string { return formatCode(randomBytes(32)); }

export function formatCode(b: Uint8Array): string {
  let bits = 0, val = 0, out = '';
  for (const x of b) { val = (val << 8) | x; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += B32[(val << (5 - bits)) & 31];
  return 'r0sync-' + out.replace(/(.{4})(?=.)/g, '$1-');
}

/** NIGHT-54a: digits that are not in a sync code, and the letter a person reading it off another screen most likely saw. */
const LOOKALIKE: Record<string, string> = { '0': 'the letter o', '1': 'the letter l or i', '8': 'the letter b', '9': 'the letter g' };
const NOT_A_CODE = 'That is not a sync code. It starts with r0sync- and has 52 letters and digits after it.';
/** Accepts the code with or without prefix, dashes, spaces, capitals or quotes; "rosync" (the letter o, as read off a
 *  screen) is the prefix too. A wrong letter or length is named, so a code typed from another device can be put right. */
export function parseCode(s: string): Uint8Array {
  const t = s.trim().replace(/^["'`\u2018\u2019\u201c\u201d]+|["'`\u2018\u2019\u201c\u201d]+$/g, '').toLowerCase()
    .replace(/^r[0o][\s-]*sync[\s-]*/, '').replace(/[\s\-\u2010-\u2015\u2212]/g, '');
  if (!/^[a-z2-7]{52}$/.test(t)) throw new Error(codeProblem(t));
  const out = new Uint8Array(32);
  let bits = 0, val = 0, o = 0;
  for (const ch of t) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8 && o < 32) { out[o++] = (val >>> (bits - 8)) & 255; bits -= 8; } }
  return out;
}

function codeProblem(t: string): string {
  const at = [...t].findIndex((c) => !/[a-z2-7]/.test(c));
  if (at >= 0) {
    const c = [...t][at], like = LOOKALIKE[c];
    const shown = /^[\x21-\x7e]$/.test(c) ? `"${c}"` : `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
    return `That is not a sync code: it has only the letters a to z and the digits 2 to 7, so ${shown} in group ${Math.floor(at / 4) + 1} cannot be in it${like ? ` (it is probably ${like})` : ''}.`;
  }
  if (t.length) return `${NOT_A_CODE} This one has ${t.length}: ${t.length < 52 ? `${52 - t.length} missing` : `${t.length - 52} too many`}.`;
  return NOT_A_CODE;
}

export function syncKeys(code: string | Uint8Array): SyncKeys {
  const ikm = typeof code === 'string' ? parseCode(code) : code;
  const k = (info: string) => hkdf(sha256, ikm, enc.encode(SYNC_V), enc.encode(info), 32);
  return { id: bytesToHex(k('id')).slice(0, 32), auth: bytesToHex(k('auth')), enc: k('enc') };
}

export const authHash = (auth: string) => bytesToHex(sha256(enc.encode(auth)));
export const recordKey = (keys: SyncKeys, name: string) => bytesToHex(hmac(sha256, keys.enc, enc.encode(name))).slice(0, 32);
const aad = (keys: SyncKeys, k: string) => enc.encode(`${SYNC_V}|${keys.id}|${k}`);

export function sealRecord(keys: SyncKeys, p: SyncPlain): WireRecord {
  const k = recordKey(keys, p.name);
  const iv = randomBytes(12);
  const ct = gcm(keys.enc, iv, aad(keys, k)).encrypt(enc.encode(JSON.stringify(p)));
  return { k, v: b64url(iv) + '.' + b64url(ct) };
}

/** Opens a record; throws if it was changed, moved to another slot or belongs to another mailbox. */
export function openRecord(keys: SyncKeys, r: WireRecord): SyncPlain {
  const [iv, ct] = String(r.v).split('.');
  if (!iv || !ct) throw new Error('sync: malformed record');
  const p = JSON.parse(dec.decode(gcm(keys.enc, b64urlDecode(iv), aad(keys, r.k)).decrypt(b64urlDecode(ct)))) as SyncPlain;
  if (typeof p?.name !== 'string' || recordKey(keys, p.name) !== r.k || typeof p.updatedAt !== 'string') throw new Error('sync: record does not match its slot');
  return p;
}

/** Fingerprint of a record's content, to tell whether it changed since the last sync. */
export const contentHash = (p: SyncPlain) => bytesToHex(sha256(enc.encode(JSON.stringify(p)))).slice(0, 32);
