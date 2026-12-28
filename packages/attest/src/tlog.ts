// Append-only Merkle log (RFC 9162 / RFC 6962 tree: SHA-256, leaf = H(0x00 || data), node = H(0x01 || left || right)).
// Used for r0's public key log: every key and app build r0 serves is an entry, and clients check that what they use is
// in the log and that the log only ever grew. Small and dependency-free apart from SHA-256.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, enc } from './bytes.ts';

const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
export const leafHash = (data: Uint8Array): Uint8Array => sha256(cat(new Uint8Array([0]), data));
export const nodeHash = (l: Uint8Array, r: Uint8Array): Uint8Array => sha256(cat(new Uint8Array([1]), l, r));
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Largest power of two strictly smaller than n (n >= 2). */
function split(n: number): number { let k = 1; while (k * 2 < n) k *= 2; return k; }

/** Merkle tree hash over leaf hashes. */
export function rootOf(leaves: Uint8Array[]): Uint8Array {
  if (leaves.length === 0) return sha256(new Uint8Array(0));
  if (leaves.length === 1) return leaves[0];
  const k = split(leaves.length);
  return nodeHash(rootOf(leaves.slice(0, k)), rootOf(leaves.slice(k)));
}

/** Audit path for leaf m in the tree of the given leaf hashes. */
export function inclusionProof(m: number, leaves: Uint8Array[]): Uint8Array[] {
  if (m < 0 || m >= leaves.length) throw new Error('index out of range');
  if (leaves.length === 1) return [];
  const k = split(leaves.length);
  return m < k ? [...inclusionProof(m, leaves.slice(0, k)), rootOf(leaves.slice(k))] : [...inclusionProof(m - k, leaves.slice(k)), rootOf(leaves.slice(0, k))];
}

/** Consistency proof that the first m leaves are a prefix of the tree of all leaves. */
export function consistencyProof(m: number, leaves: Uint8Array[]): Uint8Array[] {
  if (m < 1 || m > leaves.length) throw new Error('bad sizes');
  const sub = (m: number, d: Uint8Array[], b: boolean): Uint8Array[] => {
    if (m === d.length) return b ? [] : [rootOf(d)];
    const k = split(d.length);
    return m <= k ? [...sub(m, d.slice(0, k), b), rootOf(d.slice(k))] : [...sub(m - k, d.slice(k), false), rootOf(d.slice(0, k))];
  };
  return sub(m, leaves, true);
}

/** RFC 9162 2.1.3.2 */
export function verifyInclusion(index: number, size: number, leaf: Uint8Array, proof: Uint8Array[], root: Uint8Array): boolean {
  if (!Number.isInteger(index) || !Number.isInteger(size) || index < 0 || index >= size) return false;
  let fn = index, sn = size - 1, r = leaf;
  for (const p of proof) {
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      r = nodeHash(p, r);
      if ((fn & 1) === 0) while ((fn & 1) === 0 && fn !== 0) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); }
    } else r = nodeHash(r, p);
    fn = Math.floor(fn / 2); sn = Math.floor(sn / 2);
  }
  return sn === 0 && eq(r, root);
}

/** RFC 9162 2.1.4.2 */
export function verifyConsistency(first: number, second: number, firstRoot: Uint8Array, secondRoot: Uint8Array, proof: Uint8Array[]): boolean {
  if (!Number.isInteger(first) || !Number.isInteger(second) || first < 1 || first > second) return first === 0 && proof.length === 0;
  if (first === second) return proof.length === 0 && eq(firstRoot, secondRoot);
  if (proof.length === 0) return false;
  const path = (first & (first - 1)) === 0 ? [firstRoot, ...proof] : [...proof];
  let fn = first - 1, sn = second - 1;
  while ((fn & 1) === 1) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); }
  let fr = path[0], sr = path[0];
  for (const c of path.slice(1)) {
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      fr = nodeHash(c, fr); sr = nodeHash(c, sr);
      if ((fn & 1) === 0) while ((fn & 1) === 0 && fn !== 0) { fn = Math.floor(fn / 2); sn = Math.floor(sn / 2); }
    } else sr = nodeHash(sr, c);
    fn = Math.floor(fn / 2); sn = Math.floor(sn / 2);
  }
  return sn === 0 && eq(fr, firstRoot) && eq(sr, secondRoot);
}

// ---- r0 key log entries and signed heads ----

export type KeyLogKind = 'ohttp-key' | 'credit-issuer-key' | 'receipt-signer' | 'receipt-pq-key' | 'app-build' | 'ear-key' | 'engine-block' | 'engine-unblock' | 'checkpoint-key' | 'download' | 'tls-cert' | 'shielded-ticket-key' | 'shielded-credit-key' | 'shielded-trial-key' | 'shielded-program-ticket-key' | 'main2-credit-key' | 'check-key' | 'notary-key' | 'relay-compose' | 'forwarder-compose';
export interface KeyLogEntry { v: 1; kind: KeyLogKind; value: string; at: string; note?: string }
export interface KeyLogHead { v: 1; log: 'r0-key-log'; size: number; root: string; at: string; signer: string; signature: string }

/** Canonical bytes of an entry (fixed key order), the leaf data. */
export function entryBytes(e: KeyLogEntry): Uint8Array {
  return enc.encode(JSON.stringify({ v: e.v, kind: e.kind, value: e.value, at: e.at, ...(e.note ? { note: e.note } : {}) }));
}
export const entryLeaf = (e: KeyLogEntry) => leafHash(entryBytes(e));
export const logRoot = (entries: KeyLogEntry[]) => bytesToHex(rootOf(entries.map(entryLeaf)));
/** The text the log signer signs (EIP-191 personal message). */
export const headMessage = (h: Pick<KeyLogHead, 'size' | 'root' | 'at'>) => `r0-key-log-v1|${h.size}|${h.root}|${h.at}`;
export { bytesToHex, hexToBytes };
