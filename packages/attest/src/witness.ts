// Key log witnesses. A witness is run by someone other than r0. It fetches r0's key log, checks that it only grew since
// the head it saw last, and cosigns the new head with its own Ed25519 key. r0 can then no longer show one user a
// different log than everyone else without a witness noticing: a client only trusts a head that its pinned witnesses
// have cosigned (or a later head that extends it). Message format follows the transparency-log cosignature idea
// (domain separated, with a timestamp), adapted to r0's log.
import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes, enc } from './bytes.ts';
import { logRoot, type KeyLogEntry, type KeyLogHead } from './tlog.ts';
import type { Check } from './types.ts';
import { validName, parseVkey, parseNote, verifyCosignature, checkpointText, cosignCheckpoint, encodeVkey, SIG_COSIGN_ED25519 } from './note.ts';

export interface Witness { name: string; publicKey: string; vkey?: string }   // publicKey: Ed25519, 64 hex chars; vkey: standard witness key (item 68)
/** A standard cosignature (C2SP tlog-cosignature, Ed25519 type 0x04) of r0's checkpoint at `size` (item 68). `line` is
 *  the note signature line the witness returned; size, root and time are repeated for indexing and checked against it. */
export interface StdCosignature { v: 2; vkey: string; size: number; root: string; time: number; line: string }
/** A verified cosignature of either format, as the checks use it. */
export interface CosigView { witness: string; publicKey: string; size: number; root: string; time: number }
export interface Cosignature { v: 1; witness: string; publicKey: string; size: number; root: string; time: number; signature: string }

/** Witnesses this app build trusts. Empty until an independent party runs one; the check says so ("soon"). */
export const TRUSTED_WITNESSES: Witness[] = [];
export const WITNESS_QUORUM = 1;
/** The origin of r0's checkpoints, pinned in this build (review 69a): standard cosignatures are only ever checked
 *  against this name, never one taken from the server's config. */
export const KEYLOG_ORIGIN = 'app.r0.computer/keylog';
export const WITNESS_MAX_AGE_S = 48 * 3600;
export const WITNESS_LABEL = "Independent witnesses saw the same key log";

export const cosignMessage = (size: number, root: string, time: number) => `cosignature/v1\ntime ${time}\nr0-key-log\n${size}\n${root}\n`;

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function witnessPublicKey(secretHex: string): string { return bytesToHex(ed25519.getPublicKey(hexToBytes(secretHex))); }

export function cosign(secretHex: string, name: string, size: number, root: string, time: number): Cosignature {
  if (!NAME_RE.test(name)) throw new Error('witness name: letters, digits, . _ - (max 64)');
  const signature = bytesToHex(ed25519.sign(enc.encode(cosignMessage(size, root, time)), hexToBytes(secretHex)));
  return { v: 1, witness: name, publicKey: witnessPublicKey(secretHex), size, root, time, signature };
}

/** Exact shape, so nothing else can be stored through a cosignature. */
export function validCosig(x: unknown): x is Cosignature {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const c = x as Record<string, unknown>;
  if (Object.keys(c).some((k) => !['v', 'witness', 'publicKey', 'size', 'root', 'time', 'signature'].includes(k))) return false;
  return c.v === 1 && typeof c.witness === 'string' && NAME_RE.test(c.witness)
    && typeof c.publicKey === 'string' && /^[0-9a-f]{64}$/.test(c.publicKey)
    && Number.isSafeInteger(c.size) && (c.size as number) >= 1
    && typeof c.root === 'string' && /^[0-9a-f]{64}$/.test(c.root)
    && Number.isSafeInteger(c.time) && (c.time as number) > 0
    && typeof c.signature === 'string' && /^[0-9a-f]{128}$/.test(c.signature);
}

export function validStdCosig(x: unknown): x is StdCosignature {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const c = x as Record<string, unknown>;
  if (Object.keys(c).some((k) => !['v', 'vkey', 'size', 'root', 'time', 'line'].includes(k))) return false;
  return c.v === 2 && typeof c.vkey === 'string' && c.vkey.length <= 400 && !!parseVkey(c.vkey) && parseVkey(c.vkey)!.type === SIG_COSIGN_ED25519
    && Number.isSafeInteger(c.size) && (c.size as number) >= 1 && typeof c.root === 'string' && /^[0-9a-f]{64}$/.test(c.root)
    && Number.isSafeInteger(c.time) && (c.time as number) > 0 && typeof c.line === 'string' && c.line.length <= 400 && c.line.endsWith('\n');
}

/** Verifies a cosignature of either format; for the standard one, against r0's checkpoint body for that size. */
export function viewCosig(x: unknown, origin?: string): CosigView | undefined {
  if (validCosig(x)) return verifyCosig(x) ? { witness: x.witness, publicKey: x.publicKey, size: x.size, root: x.root, time: x.time } : undefined;
  if (!origin || !validName(origin) || !validStdCosig(x)) return undefined;
  // One signature line only, over exactly r0's checkpoint body (review 69a: no extra text through the line).
  if (x.line.indexOf('\n') !== x.line.length - 1) return undefined;
  const v = parseVkey(x.vkey)!;
  const body = checkpointText(origin, x.size, hexToBytes(x.root));
  const n = parseNote(body + '\n' + x.line);
  if (!n || n.sigs.length !== 1 || n.text !== body) return undefined;
  const r = verifyCosignature(n, v);
  if (typeof r !== 'object' || r.time !== x.time) return undefined;
  return { witness: v.name, publicKey: bytesToHex(v.publicKey), size: x.size, root: x.root, time: x.time };
}

/** A standard cosignature by a witness secret (what `r0 witness` sends when r0 publishes checkpoints). */
export function stdCosign(secretHex: string, name: string, origin: string, size: number, root: string, time: number): StdCosignature {
  if (!validName(name)) throw new Error('witness name: no spaces or "+", at most 255 bytes');
  const sk = hexToBytes(secretHex);
  return { v: 2, vkey: stdWitnessVkey(secretHex, name), size, root, time, line: cosignCheckpoint(checkpointText(origin, size, hexToBytes(root)), name, sk, time) };
}
export const stdWitnessVkey = (secretHex: string, name: string) => encodeVkey(name, SIG_COSIGN_ED25519, ed25519.getPublicKey(hexToBytes(secretHex)));

export function verifyCosig(c: Cosignature): boolean {
  try { return ed25519.verify(hexToBytes(c.signature), enc.encode(cosignMessage(c.size, c.root, c.time)), hexToBytes(c.publicKey)); } catch { return false; }
}

/** Parses "name:hex,name:hex" (CLI --witness); standard witness keys ("name+id+key", type 0x04) are accepted too. */
export function parseWitnesses(s: string): Witness[] {
  return s.split(',').filter(Boolean).map((x) => {
    if (x.includes('+')) {
      const v = parseVkey(x);
      if (!v || v.type !== SIG_COSIGN_ED25519) throw new Error(`bad witness key "${x}" (want a standard Ed25519 cosignature key)`);
      return { name: v.name, publicKey: bytesToHex(v.publicKey), vkey: x };
    }
    const [name, publicKey] = x.split(':');
    if (!NAME_RE.test(name ?? '') || !/^[0-9a-f]{64}$/.test(publicKey ?? '')) throw new Error(`bad witness "${x}" (want name:64-hex-key)`);
    return { name, publicKey };
  });
}

/** Checks the cosignatures of the pinned witnesses against the log the client just verified (head + all entries).
 *  fail: a pinned witness signed a head this log contradicts (r0 showed it a different log).
 *  warn: not enough fresh cosignatures. skip: no witness pinned yet. */
/** Allowed clock difference for cosignature times (seconds). */
export const WITNESS_SKEW_S = 300;

export function witnessCheck(p: { head: KeyLogHead; entries: KeyLogEntry[]; cosigs: unknown[]; trusted: Witness[]; quorum?: number; maxAgeS?: number; now?: number; by?: string; origin?: string }): Check {
  const by = p.by ?? 'your browser', quorum = p.quorum ?? WITNESS_QUORUM, maxAge = p.maxAgeS ?? WITNESS_MAX_AGE_S;
  const now = Math.floor((p.now ?? Date.now()) / 1000);
  const mk = (status: Check['status'], detail: string): Check => ({ id: 'witness', label: WITNESS_LABEL, status, detail, by });
  if (!p.trusted.length) return mk('skip', 'no independent witness yet (soon); the log is signed by r0 only');
  const ok: string[] = [], stale: string[] = [], behind: string[] = [], conflict: string[] = [];
  for (const w of p.trusted) {
    // Cosignatures dated in the future (beyond clock skew) are ignored: they would otherwise stay fresh forever.
    // Cosignatures of a larger log than this head are ignored too: the log may have grown between the two fetches.
    // A standard witness is matched by its full key (name, key ID and key), r0's own format by its public key.
    const mine = p.cosigs.filter((c) => (w.vkey ? validStdCosig(c) && c.vkey === w.vkey : validCosig(c) && c.publicKey === w.publicKey))
      .map((c) => viewCosig(c, p.origin)).filter((c): c is CosigView => !!c && c.time <= now + WITNESS_SKEW_S);
    let best: CosigView | undefined;
    for (const c of mine) {
      if (c.size > p.head.size) continue;
      if (logRoot(p.entries.slice(0, c.size)) !== c.root) { conflict.push(`${w.name} (size ${c.size})`); continue; }
      if (!best || c.size > best.size || (c.size === best.size && c.time > best.time)) best = c;
    }
    // Only a cosignature of this exact head covers every entry, including the newest keys (where a planted key would go).
    if (!best) continue;
    if (now - best.time > maxAge) stale.push(w.name);
    else if (best.size < p.head.size) behind.push(`${w.name} at size ${best.size}`);
    else ok.push(`${w.name} at size ${best.size}`);
  }
  if (conflict.length) return mk('fail', `a witness signed a different log: ${conflict.join(', ')}`);
  const missing = p.trusted.length - ok.length - stale.length - behind.length;
  const detail = `${ok.length} of ${p.trusted.length} witnesses (need ${quorum})${ok.length ? `: ${ok.join(', ')}` : ''}${behind.length ? `; newest of ${p.head.size} entries not yet witnessed: ${behind.join(', ')}` : ''}${stale.length ? `; older than ${maxAge / 3600} h: ${stale.join(', ')}` : ''}${missing > 0 ? `; ${missing} without a cosignature` : ''}`;
  return mk(ok.length >= quorum ? 'pass' : 'warn', detail);
}
