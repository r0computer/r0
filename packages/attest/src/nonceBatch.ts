// P6j: one hardware report for several devices, still fresh for each of them. A provider may allow one report per model
// and minute. r0's gateway then asks for a report over the root of a small Merkle tree whose leaves are the random
// numbers of the waiting devices, and gives each device the path from its own number to that root.
//
// Why that is as good as a report of your own: the root cannot be computed before your number exists, so a report
// that names the root was made after your device sent its number. A path to a root that was fixed earlier would need a
// SHA-256 preimage. Leaves and nodes are hashed under different labels, so a node never passes as a leaf. A device
// learns how many numbers were combined (roughly, from the path length) and one-way hashes of random numbers, nothing else.
//
//   leaf = SHA256("r0 nonce batch leaf v1" || nonce)      node = SHA256("r0 nonce batch node v1" || left || right)
//   an odd node at the end of a level moves up unchanged
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, enc } from './bytes.ts';

/** `path`: from the leaf up, each step the sibling hash and the side it stands on. */
export interface NonceBatch { v: 1; root: string; path: { side: 'l' | 'r'; hash: string }[] }
export const MAX_BATCH = 1024, MAX_PATH = 10;
const HEX32 = /^[0-9a-f]{64}$/;
const cat = (...xs: Uint8Array[]) => { const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of xs) { o.set(x, i); i += x.length; } return o; };
const leaf = (nonce: string) => bytesToHex(sha256(cat(enc.encode('r0 nonce batch leaf v1'), hexToBytes(nonce))));
const node = (l: string, r: string) => bytesToHex(sha256(cat(enc.encode('r0 nonce batch node v1'), hexToBytes(l), hexToBytes(r))));

/** The root over the nonces (32 bytes, lower-case hex) and each one's proof, in the same order. */
export function batchNonces(nonces: string[]): { root: string; proofs: NonceBatch[] } {
  if (nonces.length < 1 || nonces.length > MAX_BATCH || nonces.some((n) => !HEX32.test(n))) throw new Error('bad nonce batch');
  const paths: NonceBatch['path'][] = nonces.map(() => []);
  let level = nonces.map(leaf), at = nonces.map((_, i) => i);
  while (level.length > 1) {
    at.forEach((k, i) => { const s = k ^ 1; if (s < level.length) paths[i].push({ side: k & 1 ? 'l' : 'r', hash: level[s] }); });
    at = at.map((k) => k >> 1);
    level = Array.from({ length: Math.ceil(level.length / 2) }, (_, i) => (2 * i + 1 < level.length ? node(level[2 * i], level[2 * i + 1]) : level[2 * i]));
  }
  return { root: level[0], proofs: paths.map((path) => ({ v: 1, root: level[0], path })) };
}

/** The nonce the report must carry: the device's own one, or the batch root when the proof leads from it to the root.
 *  undefined: a proof is present but does not hold, so nothing in the report counts as fresh. */
export function reportNonce(own: string, batch: unknown): string | undefined {
  const mine = own.toLowerCase();
  if (batch === undefined || batch === null) return mine;
  const b = batch as NonceBatch;
  if (b.v !== 1 || !HEX32.test(mine) || typeof b.root !== 'string' || !HEX32.test(b.root) || !Array.isArray(b.path) || b.path.length > MAX_PATH) return undefined;
  let h = leaf(mine);
  for (const s of b.path) {
    if (!s || typeof s.hash !== 'string' || !HEX32.test(s.hash) || (s.side !== 'l' && s.side !== 'r')) return undefined;
    h = s.side === 'l' ? node(s.hash, h) : node(h, s.hash);
  }
  return h === b.root ? h : undefined;
}
