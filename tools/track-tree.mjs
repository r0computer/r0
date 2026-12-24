// r0 track tree v1 (experimental): Poseidon2 Merkle tree over a sorted address list, depth 20.
// leaf = P2(address), node = P2(left, right), empty leaf = 0, empty subtree d = P2(empty d-1, empty d-1).
// P2 is the Poseidon2 sponge over BN254 (rate 3, iv = inputs * 2^64), as in the track circuit.
// The app has the same tree in packages/app/src/lib/trackTree.ts; a unit test checks both give one root.
import { BarretenbergSync, BackendType } from '@aztec/bb.js';

export const DEPTH = 20;
let bb;
async function api() { return (bb ??= await BarretenbergSync.new({ backend: BackendType.Wasm, skipSrsInit: true })); }
const fr = (x) => { const b = new Uint8Array(32); let v = BigInt(x); for (let i = 31; i >= 0; i--) { b[i] = Number(v & 0xffn); v >>= 8n; } return b; };
const big = (b) => b.reduce((a, x) => (a << 8n) | BigInt(x), 0n);

export async function hasher() {
  const a = await api();
  return (xs) => big(a.poseidon2Hash({ inputs: xs.map(fr) }).hash);
}

/** Every level of the tree, bottom first (level 0 = leaves). */
export async function treeLevels(addresses) {
  if (addresses.length > 2 ** DEPTH) throw new Error('list too long for the tree');
  const H = await hasher();
  const zero = [0n];
  for (let d = 0; d < DEPTH; d++) zero.push(H([zero[d], zero[d]]));
  let level = addresses.map((a) => H([BigInt(a)]));
  const levels = [level];
  for (let d = 0; d < DEPTH; d++) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(H([level[i], i + 1 < level.length ? level[i + 1] : zero[d]]));
    if (!next.length) next.push(zero[d + 1]);
    levels.push((level = next));
  }
  return { levels, zero };
}

export async function treeRoot(addresses) {
  const { levels } = await treeLevels(addresses);
  return '0x' + levels[DEPTH][0].toString(16).padStart(64, '0');
}

/** The whole tree as one file: every level bottom-up (level d has ceil(n / 2^d) nodes, at least 1), then the
 *  DEPTH + 1 empty-subtree hashes; 32 bytes big-endian each. The app reads its path from it (no hashing on the
 *  device); a wrong file cannot help a proof, the circuit checks the path against the root. */
export async function treeNodes(addresses) {
  const { levels, zero } = await treeLevels(addresses);
  const all = [...levels.flat(), ...zero];
  const out = new Uint8Array(all.length * 32);
  all.forEach((x, i) => out.set(fr(x), i * 32));
  return out;
}
