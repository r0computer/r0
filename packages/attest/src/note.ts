// Standard transparency-log formats (C2SP signed-note, tlog-checkpoint, tlog-cosignature), so that tools and public
// witnesses that speak them can follow and cosign r0's key log. Implemented from the specification text.
//  - A note is text ending in LF, a blank line, then lines "— <key name> <base64(key ID || signature)>".
//  - Key ID = first 4 bytes of SHA-256(key name || LF || type || public key). Ed25519 note signatures are type 0x01;
//    Ed25519 checkpoint cosignatures (with an 8-byte big-endian timestamp before the signature) are type 0x04.
//  - A checkpoint body is: origin LF size LF base64(root) LF.
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { enc, dec } from './bytes.ts';

export const SIG_ED25519 = 0x01;
export const SIG_COSIGN_ED25519 = 0x04;
const DASH = '\u2014 ';
const MAX_SIGS = 100;

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
function unb64(s: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4) return undefined;
  try {
    const b = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    return b64(b) === s ? b : undefined; // canonical only
  } catch { return undefined; }
}
export { b64 as base64, unb64 as unbase64 };

/** Key names and origins: non-empty, at most 255 bytes, no spaces, no '+', no control characters. */
export const validName = (s: string) => typeof s === 'string' && s.length > 0 && enc.encode(s).length <= 255 && !/[\s+\u0000-\u001f\u007f-\u009f]/u.test(s) && !/[\ud800-\udfff]/.test(s.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ''));

export function keyId(name: string, type: number, publicKey: Uint8Array): Uint8Array {
  return sha256(new Uint8Array([...enc.encode(name), 0x0a, type, ...publicKey])).slice(0, 4);
}

export interface Vkey { name: string; id: Uint8Array; type: number; publicKey: Uint8Array }

/** "<name>+<8 hex key ID>+<base64(type || key)>". */
export function encodeVkey(name: string, type: number, publicKey: Uint8Array): string {
  const id = keyId(name, type, publicKey);
  return `${name}+${[...id].map((x) => x.toString(16).padStart(2, '0')).join('')}+${b64(new Uint8Array([type, ...publicKey]))}`;
}

export function parseVkey(s: string): Vkey | undefined {
  // The name has no '+' and the ID is hex, so split at the first two; the base64 key may itself contain '+'.
  const m = typeof s === 'string' ? /^([^+]+)\+([^+]+)\+(.+)$/.exec(s) : null;
  const parts = m ? [m[1], m[2], m[3]] : [];
  if (parts.length !== 3 || !validName(parts[0]) || !/^[0-9a-f]{8}$/.test(parts[1])) return undefined;
  const raw = unb64(parts[2]);
  if (!raw || raw.length !== 33 || (raw[0] !== SIG_ED25519 && raw[0] !== SIG_COSIGN_ED25519)) return undefined;
  const v: Vkey = { name: parts[0], type: raw[0], publicKey: raw.slice(1), id: Uint8Array.from(parts[1].match(/../g)!.map((h) => parseInt(h, 16))) };
  const want = keyId(v.name, v.type, v.publicKey);
  return want.every((x, i) => x === v.id[i]) ? v : undefined;
}

export interface NoteSig { name: string; id: Uint8Array; sig: Uint8Array }
export interface Note { text: string; sigs: NoteSig[] }

export function parseNote(s: string): Note | undefined {
  if (typeof s !== 'string' || /[\u0000-\u0009\u000b-\u001f\u007f]/.test(s)) return undefined;
  const cut = s.lastIndexOf('\n\n');
  if (cut < 0 || !s.endsWith('\n')) return undefined;
  const text = s.slice(0, cut + 1);
  const lines = s.slice(cut + 2, -1).split('\n');
  if (!lines.length || lines.length > MAX_SIGS) return undefined;
  const sigs: NoteSig[] = [];
  for (const l of lines) {
    if (!l.startsWith(DASH)) return undefined;
    const [name, sb, extra] = l.slice(DASH.length).split(' ');
    if (extra !== undefined || !validName(name)) return undefined;
    const raw = unb64(sb ?? '');
    if (!raw || raw.length < 5) return undefined;
    sigs.push({ name, id: raw.slice(0, 4), sig: raw.slice(4) });
  }
  return { text, sigs };
}

export const sigLine = (name: string, id: Uint8Array, sig: Uint8Array) => `${DASH}${name} ${b64(new Uint8Array([...id, ...sig]))}\n`;

/** Signs note text (which must end in LF) with an Ed25519 key (type 0x01). */
export function signNote(text: string, name: string, secret: Uint8Array): string {
  if (!text.endsWith('\n')) throw new Error('note text must end with a newline');
  const pub = ed25519.getPublicKey(secret);
  return `${text}\n${sigLine(name, keyId(name, SIG_ED25519, pub), ed25519.sign(enc.encode(text), secret))}`;
}

const sameId = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The note's signature by `v` (type 0x01): 'ok', 'bad' (a signature by that key that does not verify), or 'none'. */
export function verifyNoteSig(n: Note, v: Vkey): 'ok' | 'bad' | 'none' {
  if (v.type !== SIG_ED25519) return 'none';
  const mine = n.sigs.filter((s) => s.name === v.name && sameId(s.id, v.id));
  if (!mine.length) return 'none';
  for (const s of mine) {
    let ok = false;
    try { ok = s.sig.length === 64 && ed25519.verify(s.sig, enc.encode(n.text), v.publicKey); } catch { ok = false; }
    if (!ok) return 'bad';
  }
  return 'ok';
}

export interface Checkpoint { origin: string; size: number; root: Uint8Array; extensions: string[] }

export function checkpointText(origin: string, size: number, root: Uint8Array): string {
  if (!validName(origin)) throw new Error('bad origin');
  return `${origin}\n${size}\n${b64(root)}\n`;
}

export function parseCheckpoint(text: string): Checkpoint | undefined {
  const lines = text.split('\n');
  if (lines.pop() !== '' || lines.length < 3) return undefined;
  const [origin, size, root, ...extensions] = lines;
  if (!validName(origin) || !/^(0|[1-9]\d{0,15})$/.test(size) || extensions.some((e) => !e)) return undefined;
  const r = unb64(root);
  if (!r || r.length !== 32) return undefined;
  if (!Number.isSafeInteger(Number(size))) return undefined; // review 96c: 16 digits can pass 2^53
  return { origin, size: Number(size), root: r, extensions };
}

/** The message an Ed25519 checkpoint cosignature (type 0x04) signs. */
export const cosignedMessage = (checkpointBody: string, time: number) => `cosignature/v1\ntime ${time}\n${checkpointBody}`;

/** A cosignature line for a checkpoint body by a witness key (type 0x04). */
export function cosignCheckpoint(checkpointBody: string, name: string, secret: Uint8Array, time: number): string {
  const pub = ed25519.getPublicKey(secret);
  const t = new Uint8Array(8);
  new DataView(t.buffer).setBigUint64(0, BigInt(time));
  const sig = ed25519.sign(enc.encode(cosignedMessage(checkpointBody, time)), secret);
  return sigLine(name, keyId(name, SIG_COSIGN_ED25519, pub), new Uint8Array([...t, ...sig]));
}

/** The time of a valid cosignature by `v` (type 0x04) on this note's checkpoint, 'bad', or 'none'. */
export function verifyCosignature(n: Note, v: Vkey): { time: number } | 'bad' | 'none' {
  if (v.type !== SIG_COSIGN_ED25519) return 'none';
  const mine = n.sigs.filter((s) => s.name === v.name && sameId(s.id, v.id));
  if (!mine.length) return 'none';
  let best: number | undefined;
  for (const s of mine) {
    if (s.sig.length !== 72) return 'bad';
    const time = Number(new DataView(s.sig.buffer, s.sig.byteOffset, 8).getBigUint64(0));
    let ok = false;
    try { ok = Number.isSafeInteger(time) && ed25519.verify(s.sig.slice(8), enc.encode(cosignedMessage(n.text, time)), v.publicKey); } catch { ok = false; }
    if (!ok) return 'bad';
    best = Math.max(best ?? 0, time);
  }
  return { time: best! };
}

export const noteText = (s: Uint8Array) => dec.decode(s);
