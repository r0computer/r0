// P6j: one report for several devices. Every device's nonce leads to the root; nothing else does.
import { describe, it, expect } from 'vitest';
import { batchNonces, reportNonce, MAX_BATCH } from '../src/nonceBatch.ts';
import { randomBytes, bytesToHex } from '../src/bytes.ts';

const n = () => bytesToHex(randomBytes(32));
describe('shared nonce (P6j)', () => {
  it('without a proof the report must carry our own nonce', () => { const a = n(); expect(reportNonce(a.toUpperCase(), undefined)).toBe(a); });
  it('every nonce of a batch of any size leads to the root, and only with its own proof', () => {
    for (const size of [1, 2, 3, 4, 5, 7, 8, 9, 31, 33, 100]) {
      const ns = Array.from({ length: size }, n), { root, proofs } = batchNonces(ns);
      ns.forEach((x, i) => expect(reportNonce(x, JSON.parse(JSON.stringify(proofs[i])))).toBe(root));
      expect(reportNonce(n(), proofs[0])).toBeUndefined();
      if (size > 1) expect(reportNonce(ns[0], proofs[1])).toBeUndefined();
      expect(ns).not.toContain(root);
    }
  });
  it('largest batch fits the path limit', () => { const ns = Array.from({ length: MAX_BATCH }, n), b = batchNonces(ns); expect(reportNonce(ns[MAX_BATCH - 1], b.proofs[MAX_BATCH - 1])).toBe(b.root); });
  it('a changed root, sibling, side, version or shape never counts', () => {
    const ns = [n(), n(), n()], { root, proofs } = batchNonces(ns), p = proofs[0];
    const bad: unknown[] = [{ ...p, root: n() }, { ...p, v: 2 }, { ...p, path: [] }, { ...p, path: [{ ...p.path[0], side: 'l' }, p.path[1]] }, { ...p, path: [{ ...p.path[0], hash: n() }, p.path[1]] },
      { ...p, path: [...p.path, null] }, { ...p, path: 'x' }, { ...p, path: Array(11).fill(p.path[0]) }, { root, path: p.path }, true, 'x', 0, [], {}];
    for (const b of bad) expect(reportNonce(ns[0], b), JSON.stringify(b)).toBeUndefined();
  });
  it('a report made earlier cannot be claimed: the old root is no proof for a new nonce, nor is a nonce equal to a node', () => {
    const old = batchNonces([n(), n(), n(), n()]), mine = n();
    expect(reportNonce(mine, { v: 1, root: old.root, path: [] })).toBeUndefined();
    // a node presented as if it were a leaf: hashed under the leaf label first, so it does not match
    const node = old.proofs[0].path[1].hash;
    expect(reportNonce(node, { v: 1, root: old.root, path: [{ side: 'l', hash: old.proofs[2].path[1].hash }] })).toBeUndefined();
  });
  it('refuses bad input', () => { expect(() => batchNonces([])).toThrow(); expect(() => batchNonces(['zz'])).toThrow(); });
});
