// TRACK-zk: the list tree, same as tools/track-tree.mjs. leaf = P2(address), node = P2(left, right), empty leaf = 0,
// empty subtree d = P2(empty d-1, empty d-1); depth 20. The device reads its path from the published nodes file
// (the same bytes for everyone, pinned in the list index); it never hashes the tree and never asks for one path.
export const DEPTH = 20;

export interface Path { root: bigint; siblings: bigint[]; bits: boolean[] }

const at = (b: Uint8Array, i: number) => { let x = 0n; for (let k = 0; k < 32; k++) x = (x << 8n) | BigInt(b[i * 32 + k]); return x; };

/** Level sizes for a list of n addresses: n, ceil(n/2), ... down to level DEPTH (each at least 1). */
export function levelSizes(n: number): number[] {
  const s = [n];
  for (let d = 0; d < DEPTH; d++) s.push(Math.max(1, Math.ceil(s[d] / 2)));
  return s;
}

export function pathFromNodes(nodes: Uint8Array, n: number, index: number): Path {
  if (n < 1 || n > 2 ** DEPTH) throw new Error('list size out of range');
  if (index < 0 || index >= n) throw new Error('address not in the list');
  const sizes = levelSizes(n);
  const total = sizes.reduce((a, b) => a + b, 0);
  if (nodes.length !== (total + DEPTH + 1) * 32) throw new Error('The tree file does not fit the list.');
  const zero = (d: number) => at(nodes, total + d);
  const siblings: bigint[] = [], bits: boolean[] = [];
  let off = 0, i = index;
  for (let d = 0; d < DEPTH; d++) {
    const s = i ^ 1;
    siblings.push(s < sizes[d] ? at(nodes, off + s) : zero(d));
    bits.push((i & 1) === 1);
    off += sizes[d]; i >>= 1;
  }
  return { root: at(nodes, off), siblings, bits };
}

export const rootHex = (x: bigint) => '0x' + x.toString(16).padStart(64, '0');
