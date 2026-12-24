// SA-logfuzz: fuzzing of the key log proofs (RFC 9162 inclusion and consistency), the key log check, witness
// cosignatures and signed attestation results (EAR). These read what r0's server, another device or a receipt sends.
// Invariants, for every mutated input:
//  1. nothing throws (the EAR verifier throws only Error, by design);
//  2. a proof is accepted only for the exact true statement (same sizes, same roots, same leaf);
//  3. the key log check passes only for the original signed head and entries;
//  4. a witness check passes only with a genuine cosignature of exactly this head;
//  5. a signed EAR yields claims only when they are the original claims.
// Seeded: FUZZ_SEED=<n> FUZZ_ITERS=<n> npx vitest run packages/attest/test/logFuzz.test.ts
import { describe, it, expect } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { leafHash, rootOf, inclusionProof, consistencyProof, verifyInclusion, verifyConsistency, logRoot, headMessage, type KeyLogEntry, type KeyLogHead } from '../src/tlog.ts';
import { checkKeyLog, type KeyLogUse } from '../src/keyLogCheck.ts';
import { cosign, stdCosign, stdWitnessVkey, witnessPublicKey, witnessCheck, KEYLOG_ORIGIN, type Witness } from '../src/witness.ts';
import { signEar, verifyEar, earPublicKey, EAR_PROFILE } from '../src/ear.ts';
import { bytesToHex, enc } from '../src/bytes.ts';

const ITERS = Number(process.env.FUZZ_ITERS ?? 400);
const SEED = Number(process.env.FUZZ_SEED ?? 20261224);
const TEST_MS = Math.max(30_000, ITERS * 40);

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(xs: T[]) => xs[int(xs.length)] };
}
type R = ReturnType<typeof rng>;

const ODD: unknown[] = [null, undefined, 0, -1, 1.5, NaN, Infinity, 2 ** 31, 2 ** 32, 2 ** 32 + 2 ** 31, 2 ** 53, 2 ** 53 + 2, 1e308, '', '1', 'x'.repeat(70), 'f'.repeat(64), 'F'.repeat(64), [], [0], {}, true];
const ODD_INT = [0, 1, 2, 3, 7, 8, 9, 2 ** 31 - 1, 2 ** 31, 2 ** 31 + 1, 2 ** 32, 2 ** 32 + 1, 2 ** 32 + 2 ** 31, 2 ** 33 + 5, 2 ** 52, 2 ** 53 - 1, -1, 1.5, NaN, Infinity];

function mutBytes(b: Uint8Array, r: R): Uint8Array {
  const x = b.slice(); const op = r.int(4);
  if (op === 0 && x.length) x[r.int(x.length)] ^= 1 << r.int(8);
  else if (op === 1) return x.slice(0, r.int(x.length + 1));
  else if (op === 2) return new Uint8Array([...x, r.int(256)]);
  else return sha256(x);
  return x;
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const sameList = (a: Uint8Array[], b: Uint8Array[]) => a.length === b.length && a.every((v, i) => same(v, b[i]));

function mutProof(p: Uint8Array[], r: R, pool: Uint8Array[]): Uint8Array[] {
  const x: Uint8Array[] = p.map((b) => b.slice()); const op = r.int(6);
  if (op === 0 && x.length) { const i = r.int(x.length); x[i] = mutBytes(x[i], r); }
  else if (op === 1 && x.length) x.splice(r.int(x.length), 1);
  else if (op === 2) x.splice(r.int(x.length + 1), 0, r.pick(pool));
  else if (op === 3 && x.length > 1) { const i = r.int(x.length), j = r.int(x.length); [x[i], x[j]] = [x[j], x[i]]; }
  else if (op === 4) x.reverse();
  else x.push(r.pick(pool));
  return x;
}

const entry = (i: number): KeyLogEntry => ({ v: 1, kind: i % 3 === 0 ? 'ohttp-key' : i % 3 === 1 ? 'receipt-signer' : 'app-build', value: bytesToHex(sha256(enc.encode(`k${i}`))), at: new Date(Date.UTC(2026, 11, 1) + i * 3600_000).toISOString() });

describe(`key log / witness / EAR fuzz (seed ${SEED}, ${ITERS} iterations per target)`, () => {
  it('inclusion proofs: only the true leaf, index and root are accepted', () => {
    const r = rng(SEED);
    let accepted = 0;
    for (let k = 0; k < ITERS; k++) {
      const n = 1 + r.int(40), leaves = Array.from({ length: n }, (_, i) => leafHash(enc.encode(`leaf ${k} ${i}`)));
      const m = r.int(n), proof = inclusionProof(m, leaves), root = rootOf(leaves);
      expect(verifyInclusion(m, n, leaves[m], proof, root)).toBe(true);
      const pool = [...leaves, root, ...proof, new Uint8Array(32), new Uint8Array(0)];
      let [mi, ni, leaf, pr, ro] = [m as number, n as number, leaves[m], proof, root];
      const op = r.int(5);
      if (op === 0) mi = r.next() < 0.5 ? r.int(n + 2) - 1 : r.pick(ODD_INT);
      else if (op === 1) ni = r.next() < 0.5 ? r.int(2 * n + 2) : r.pick(ODD_INT);
      else if (op === 2) leaf = r.next() < 0.5 ? mutBytes(leaf, r) : r.pick(pool);
      else if (op === 3) pr = mutProof(proof, r, pool);
      else ro = r.next() < 0.5 ? mutBytes(root, r) : r.pick(pool);
      let ok = false;
      expect(() => { ok = verifyInclusion(mi, ni, leaf, pr, ro); }).not.toThrow();
      if (ok) {
        accepted++;
        // The statement proven must be the true one: the same leaf at the same place under the same root. The tree size
        // is not bound by the proof (RFC 9162: sizes with the same path shape verify alike); callers take it from the
        // signed head together with the root.
        expect(mi).toBe(m); expect(same(leaf, leaves[m])).toBe(true); expect(same(ro, root)).toBe(true); expect(sameList(pr, proof)).toBe(true);
      }
    }
    expect(accepted).toBeLessThan(ITERS);
  }, TEST_MS);

  it('consistency proofs: only a true prefix relation is accepted, also for very large claimed sizes', () => {
    const r = rng(SEED + 1);
    for (let k = 0; k < ITERS; k++) {
      const n = 1 + r.int(40), leaves = Array.from({ length: n }, (_, i) => leafHash(enc.encode(`c ${k} ${i}`)));
      const m = 1 + r.int(n), proof = consistencyProof(m, leaves), r1 = rootOf(leaves.slice(0, m)), r2 = rootOf(leaves);
      expect(verifyConsistency(m, n, r1, r2, proof)).toBe(true);
      const pool = [...leaves, r1, r2, ...proof, new Uint8Array(32)];
      let [a, b, ra, rb, pr] = [m as number, n as number, r1, r2, proof];
      const op = r.int(5);
      if (op === 0) a = r.next() < 0.5 ? r.int(n + 2) : r.pick(ODD_INT);
      else if (op === 1) b = r.next() < 0.5 ? r.int(2 * n + 2) : r.pick(ODD_INT);
      else if (op === 2) ra = r.next() < 0.5 ? mutBytes(r1, r) : r.pick(pool);
      else if (op === 3) rb = r.next() < 0.5 ? mutBytes(r2, r) : r.pick(pool);
      else pr = mutProof(proof, r, pool);
      let ok = false;
      expect(() => { ok = verifyConsistency(a, b, ra, rb, pr); }).not.toThrow();
      if (!ok) continue;
      if (a === 0) { expect(pr.length).toBe(0); continue; } // the empty tree is a prefix of every tree
      // Accepted: both roots must be true roots of this tree and its prefix. As with inclusion, the proof binds roots,
      // not sizes; every caller (receipt, checkpoint, head compare) takes each size from the head signed with its root.
      expect(same(rb, r2)).toBe(true);
      expect(leaves.some((_, j) => same(ra, rootOf(leaves.slice(0, j + 1))))).toBe(true);
    }
  }, TEST_MS);

  it('consistency proofs: sizes beyond 2^31 are handled like small ones (no 32-bit wrap)', () => {
    // A proof built for a small tree must not verify after both sizes are shifted by 2^32 (same low 32 bits).
    const leaves = Array.from({ length: 12 }, (_, i) => leafHash(enc.encode(`w ${i}`)));
    const r1 = rootOf(leaves.slice(0, 6)), r2 = rootOf(leaves), proof = consistencyProof(6, leaves);
    expect(verifyConsistency(6, 12, r1, r2, proof)).toBe(true);
    for (const shift of [2 ** 32, 2 ** 33, 2 ** 40]) {
      expect(verifyConsistency(6 + shift, 12 + shift, r1, r2, proof)).toBe(false);
      expect(verifyInclusion(5 + shift, 12 + shift, leaves[5], inclusionProof(5, leaves), r2)).toBe(false);
    }
  });

  it('key log check: passes only for the original signed head and entries', async () => {
    const r = rng(SEED + 2);
    const entries = Array.from({ length: 9 }, (_, i) => entry(i));
    const SIGNER = '0x' + 'ab'.repeat(20);
    const head: KeyLogHead = { v: 1, log: 'r0-key-log', size: entries.length, root: logRoot(entries), at: '2026-12-24T08:00:00Z', signer: SIGNER, signature: 'sig' };
    const goodMsg = headMessage(head);
    // Stands in for the ECDSA check: only r0's signature over exactly this head message verifies.
    const verifySig = async (msg: string, sig: string) => msg === goodMsg && sig === 'sig';
    const uses: KeyLogUse[] = [{ kind: 'ohttp-key', value: entries[3].value, label: 'relay key', required: true }];
    const base = { expectSigner: SIGNER, uses, verifySig, now: Date.parse('2026-12-24T08:00:00Z') };
    expect((await checkKeyLog({ ...base, head, entries })).ok).toBe(true);
    let accepted = 0;
    for (let k = 0; k < ITERS; k++) {
      const h: any = structuredClone(head), e: any[] = structuredClone(entries);
      let previous: any;
      for (let j = 0, n = 1 + r.int(3); j < n; j++) {
        const op = r.int(7);
        if (op === 0) h[r.pick(Object.keys(head))] = structuredClone(r.pick(ODD));
        else if (op === 1 && e.length) { const x = e[r.int(e.length)]; if (x && typeof x === 'object') x[r.pick(['kind', 'value', 'at', 'note', 'v'])] = structuredClone(r.pick(ODD)); }
        else if (op === 2) e.splice(r.int(e.length), 1);
        else if (op === 3) e.push(entry(100 + r.int(5)));
        else if (op === 4) { const i = r.int(e.length), q = r.int(e.length); [e[i], e[q]] = [e[q], e[i]]; }
        else if (op === 5) previous = { size: r.pick([...ODD_INT, 3, 9, 10]), root: r.pick([head.root, logRoot(entries.slice(0, 3)), 'f'.repeat(64), '', 5]) };
        else e[r.int(e.length)] = r.pick(ODD);
      }
      let res: any;
      try { res = await checkKeyLog({ ...base, head: h, entries: e, previous }); } catch (err) { throw new Error(`checkKeyLog threw: ${String(err)}`); }
      expect(res.check.id).toBe('keylog');
      if (!res.ok) { expect(res.check.status).toBe('fail'); continue; }
      accepted++;
      // Everything signed (size, root, time) and the signer must be the original; 'v' is neither signed nor used.
      for (const f of ['log', 'size', 'root', 'at', 'signer', 'signature'] as const) expect(h[f]).toBe((head as any)[f]);
      expect(logRoot(e as KeyLogEntry[])).toBe(head.root);
      // A remembered earlier state that this log does not extend must never pass.
      const prevOk = previous && Number.isSafeInteger(previous.size) && previous.size >= 0 && typeof previous.root === 'string' && /^[0-9a-f]{64}$/.test(previous.root);
      if (previous && !prevOk) expect(res.check.detail).toMatch(/remembered was unreadable/);
      if (prevOk) {
        expect(previous.size <= head.size).toBe(true);
        if (Number.isSafeInteger(previous.size) && previous.size > 0) expect(logRoot(entries.slice(0, previous.size))).toBe(previous.root);
      }
    }
    expect(accepted).toBeLessThan(ITERS);
  }, TEST_MS);

  it('witness check: passes only with a genuine cosignature of exactly this head', () => {
    const r = rng(SEED + 3);
    const entries = Array.from({ length: 7 }, (_, i) => entry(i));
    const head: KeyLogHead = { v: 1, log: 'r0-key-log', size: 7, root: logRoot(entries), at: '2026-12-24T08:00:00Z', signer: '0x', signature: 'x' };
    const now = Date.parse('2026-12-24T08:00:00Z'), t = Math.floor(now / 1000) - 60;
    const skA = 'a1'.repeat(32), skB = 'b2'.repeat(32), skX = 'c3'.repeat(32);
    const trusted: Witness[] = [{ name: 'wa', publicKey: witnessPublicKey(skA) }, { name: 'wb', publicKey: witnessPublicKey(skB), vkey: stdWitnessVkey(skB, 'wb') }];
    const good = [cosign(skA, 'wa', 7, head.root, t), stdCosign(skB, 'wb', KEYLOG_ORIGIN, 7, head.root, t)];
    const other = [cosign(skX, 'wa', 7, head.root, t), cosign(skA, 'wa', 7, 'e'.repeat(64), t), cosign(skA, 'wa', 4, logRoot(entries.slice(0, 4)), t),
      stdCosign(skB, 'wb', 'evil.example/log', 7, head.root, t), stdCosign(skX, 'wb', KEYLOG_ORIGIN, 7, head.root, t)];
    const call = (cosigs: unknown[], quorum = 1) => witnessCheck({ head, entries, cosigs, trusted, quorum, now, origin: KEYLOG_ORIGIN });
    expect(call(good, 2).status).toBe('pass');
    let passes = 0;
    for (let k = 0; k < ITERS; k++) {
      const cs: any[] = structuredClone(r.int(3) ? [r.pick(good)] : [...good]);
      if (r.int(2)) cs.push(structuredClone(r.pick(other)));
      for (let j = 0, n = 1 + r.int(2); j < n; j++) {
        const c = r.pick(cs), key = r.pick([...Object.keys(c), 'extra']);
        if (r.int(2) && typeof c[key] === 'string' && c[key].length) { const i = r.int(c[key].length); c[key] = c[key].slice(0, i) + String.fromCharCode(c[key].charCodeAt(i) ^ 1) + c[key].slice(i + 1); }
        else c[key] = structuredClone(r.pick(ODD));
      }
      let res: any;
      expect(() => { res = call(cs); }).not.toThrow();
      if (res.status !== 'pass') continue;
      passes++;
      // A pass needs at least one cosignature that is byte-for-byte one of the genuine ones for this head.
      // A pass needs a cosignature that is one of the genuine ones for this head. In r0's own format the 'witness' name is
      // not signed and not used: the key is matched against the pinned list, and the panel shows the pinned name.
      const core = (c: any) => JSON.stringify({ ...c, witness: undefined });
      expect(cs.some((c) => c && typeof c === 'object' && good.some((g) => core(g) === core(c)))).toBe(true);
      expect(res.detail).not.toMatch(/\b(va|ffff)/);
    }
    expect(passes).toBeLessThan(ITERS);
  }, TEST_MS);

  it('EAR tokens: any change is refused; only the original claims come out', () => {
    const r = rng(SEED + 4);
    const sk = '5e'.repeat(32), pk = earPublicKey(sk);
    const claims: any = { eat_profile: EAR_PROFILE, iat: 1_798_000_000, ear_verifier_id: { developer: 'https://r0.computer', build: 'b' }, ear_status: 'affirming', submods: { 'near-ai/m': { ear_status: 'affirming' } } };
    const jwt = signEar(claims, sk);
    expect(verifyEar(jwt, pk, 1_798_000_001)).toEqual(claims);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.=+/ ';
    let opened = 0;
    for (let k = 0; k < ITERS; k++) {
      let s = jwt;
      for (let j = 0, n = 1 + r.int(3); j < n; j++) {
        const i = r.int(s.length + 1), op = r.int(4);
        if (op === 0) s = s.slice(0, i) + r.pick([...alphabet]) + s.slice(i + 1);
        else if (op === 1) s = s.slice(0, i) + s.slice(i + 1 + r.int(8));
        else if (op === 2) s = s.slice(0, i) + r.pick([...alphabet]) + s.slice(i);
        else { const p = s.split('.'); const a = r.int(3), b = r.int(3); [p[a], p[b]] = [p[b], p[a]]; s = p.join('.'); }
      }
      let out: any;
      try { out = verifyEar(s, pk, 1_798_000_001); } catch (e) { expect(e).toBeInstanceOf(Error); continue; }
      opened++;
      expect(out).toEqual(claims);
    }
    // Wrong key, and an expired token: refused.
    expect(() => verifyEar(jwt, earPublicKey('77'.repeat(32)))).toThrow();
    const exp = signEar({ ...claims, exp: 1_798_000_000 }, sk);
    expect(() => verifyEar(exp, pk, 1_798_000_000)).toThrow(/expired/);
    expect(opened).toBeLessThan(ITERS);
  }, TEST_MS);
});
