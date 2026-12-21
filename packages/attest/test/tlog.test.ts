import { describe, it, expect } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { leafHash, nodeHash, rootOf, inclusionProof, consistencyProof, verifyInclusion, verifyConsistency, entryBytes, logRoot, type KeyLogEntry } from '../src/tlog.ts';
import { bytesToHex, enc } from '../src/bytes.ts';

const leaves = (n: number) => Array.from({ length: n }, (_, i) => leafHash(enc.encode(`leaf ${i}`)));

describe('Merkle log (RFC 9162)', () => {
  it('matches the RFC 6962 reference values for the empty tree and small trees', () => {
    expect(bytesToHex(rootOf([]))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    const l = leaves(3);
    expect(rootOf(l)).toEqual(nodeHash(nodeHash(l[0], l[1]), l[2]));
    // RFC 6962 test vector: leaf hash of the empty string
    expect(bytesToHex(leafHash(new Uint8Array(0)))).toBe('6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d');
  });

  it('every inclusion proof verifies, and fails for a wrong leaf, index or root (n = 1..33)', () => {
    for (let n = 1; n <= 33; n++) {
      const l = leaves(n), root = rootOf(l);
      for (let i = 0; i < n; i++) {
        const p = inclusionProof(i, l);
        expect(verifyInclusion(i, n, l[i], p, root)).toBe(true);
        expect(verifyInclusion(i, n, sha256(l[i]), p, root)).toBe(false);
        if (n > 1) expect(verifyInclusion((i + 1) % n, n, l[i], p, root)).toBe(false);
        // (the tree size is bound by the signed head, not by the audit path: n and n+1 can share a path shape)
        if (i === n - 1 && n > 1 && (n & (n - 1)) !== 0) expect(verifyInclusion(i, n - 1, l[i], p, root)).toBe(false);
        expect(verifyInclusion(i, n, l[i], p, sha256(root))).toBe(false);
      }
      expect(verifyInclusion(n, n, l[0], [], root)).toBe(false);
    }
  });

  it('every consistency proof verifies, and a rewritten history fails (m <= n <= 33)', () => {
    for (let n = 1; n <= 33; n++) {
      const l = leaves(n);
      for (let m = 1; m <= n; m++) {
        const p = consistencyProof(m, l);
        expect(verifyConsistency(m, n, rootOf(l.slice(0, m)), rootOf(l), p)).toBe(true);
        const forked = [...l]; forked[m - 1] = sha256(forked[m - 1]); // change an entry the old head already covered
        if (m < n) expect(verifyConsistency(m, n, rootOf(l.slice(0, m)), rootOf(forked), consistencyProof(m, forked))).toBe(false);
        if (m < n) expect(verifyConsistency(m, n, sha256(rootOf(l.slice(0, m))), rootOf(l), p)).toBe(false);
      }
    }
    expect(verifyConsistency(0, 5, new Uint8Array(32), new Uint8Array(32), [])).toBe(true);
    expect(verifyConsistency(3, 2, new Uint8Array(32), new Uint8Array(32), [])).toBe(false);
  });

  it('entries have one canonical encoding', () => {
    const a: KeyLogEntry = { v: 1, kind: 'ohttp-key', value: 'ab', at: '2026-12-19T20:00:00Z' };
    const b = { at: a.at, value: 'ab', kind: 'ohttp-key', v: 1 } as KeyLogEntry;
    expect(entryBytes(a)).toEqual(entryBytes(b));
    expect(logRoot([a])).toBe(bytesToHex(leafHash(entryBytes(a))));
  });
});
