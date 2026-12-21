import { describe, it, expect } from 'vitest';
import { cosign, verifyCosig, validCosig, witnessCheck, witnessPublicKey, parseWitnesses, cosignMessage } from '../src/witness.ts';
import { logRoot, type KeyLogEntry, type KeyLogHead } from '../src/tlog.ts';
import { bytesToHex, randomBytes } from '../src/bytes.ts';

const e = (i: number): KeyLogEntry => ({ v: 1, kind: 'ohttp-key', value: 'aa' + i, at: '2026-12-19T00:00:00Z' });
const entries = [e(1), e(2), e(3), e(4)];
const head = (n: number): KeyLogHead => ({ v: 1, log: 'r0-key-log', size: n, root: logRoot(entries.slice(0, n)), at: 'x', signer: '0x', signature: '0x' });
const now = 1_800_000_000_000, t = now / 1000;
const kA = bytesToHex(randomBytes(32)), kB = bytesToHex(randomBytes(32));
const A = { name: 'alice.example', publicKey: witnessPublicKey(kA) }, B = { name: 'bob', publicKey: witnessPublicKey(kB) };

describe('key log witnesses', () => {
  it('cosignatures are domain separated, verify, and have a strict shape', () => {
    const c = cosign(kA, A.name, 3, head(3).root, t);
    expect(cosignMessage(3, 'ab', 5)).toBe('cosignature/v1\ntime 5\nr0-key-log\n3\nab\n');
    expect(validCosig(c) && verifyCosig(c)).toBe(true);
    expect(verifyCosig({ ...c, size: 2 })).toBe(false);
    expect(verifyCosig({ ...c, publicKey: B.publicKey })).toBe(false);
    for (const bad of [{ ...c, extra: 1 }, { ...c, witness: 'a b' }, { ...c, size: 0 }, { ...c, root: 'x' }, { ...c, signature: 'ab' }, { ...c, v: 2 }]) expect(validCosig(bad)).toBe(false);
    expect(() => cosign(kA, 'bad name', 1, head(1).root, t)).toThrow();
    expect(parseWitnesses(`${A.name}:${A.publicKey},${B.name}:${B.publicKey}`)).toEqual([A, B]);
    expect(() => parseWitnesses('x:123')).toThrow();
  });
  it('passes on a fresh cosignature of this exact head, warns on a prefix, when missing or old, skips when none pinned', () => {
    const H = head(4);
    expect(witnessCheck({ head: H, entries, cosigs: [], trusted: [], now }).status).toBe('skip');
    const exact = cosign(kA, A.name, 4, H.root, t - 60);
    const r = witnessCheck({ head: H, entries, cosigs: [exact], trusted: [A], now });
    expect(r.status).toBe('pass');
    expect(r.detail).toMatch(/1 of 1 witnesses \(need 1\): alice.example at size 4/);
    expect(witnessCheck({ head: H, entries, cosigs: [exact], trusted: [A, B], now, quorum: 2 }).status).toBe('warn');
    // A cosigned prefix does not cover the newest entries, where a planted key would go (split view on new entries).
    const prefix = cosign(kA, A.name, 2, head(2).root, t - 60);
    const p = witnessCheck({ head: H, entries, cosigs: [prefix], trusted: [A], now });
    expect(p.status).toBe('warn');
    expect(p.detail).toMatch(/newest of 4 entries not yet witnessed: alice.example at size 2/);
    expect(witnessCheck({ head: H, entries, cosigs: [prefix, exact], trusted: [A], now }).status).toBe('pass');
    // A cosignature dated in the future is ignored (it would stay fresh forever).
    expect(witnessCheck({ head: H, entries, cosigs: [cosign(kA, A.name, 4, H.root, t + 86400 * 365)], trusted: [A], now }).detail).toMatch(/1 without a cosignature/);
    const old = cosign(kA, A.name, 4, H.root, t - 3 * 86400);
    expect(witnessCheck({ head: H, entries, cosigs: [old], trusted: [A], now }).detail).toMatch(/older than 48 h: alice/);
    // a cosignature by an unpinned key or with a bad signature counts for nothing
    expect(witnessCheck({ head: H, entries, cosigs: [{ ...cosign(kB, A.name, 4, H.root, t), publicKey: A.publicKey }], trusted: [A], now }).status).toBe('warn');
  });
  it('fails when a pinned witness signed a log this one contradicts (split view)', () => {
    const other = [e(1), e(9)];
    const split = cosign(kA, A.name, 2, logRoot(other), t);
    const r = witnessCheck({ head: head(4), entries, cosigs: [split, cosign(kB, B.name, 4, head(4).root, t)], trusted: [A, B], now });
    expect(r.status).toBe('fail');
    expect(r.detail).toMatch(/different log: alice.example \(size 2\)/);
    // A witness that already saw a longer log is not a conflict: the log may have grown between the two fetches.
    expect(witnessCheck({ head: head(3), entries: entries.slice(0, 3), cosigs: [cosign(kA, A.name, 4, head(4).root, t)], trusted: [A], now }).status).toBe('warn');
  });
});

describe('standard cosignatures (item 68)', async () => {
  const { stdCosign, stdWitnessVkey, viewCosig, validStdCosig } = await import('../src/witness.ts');
  const ORIGIN = 'app.r0.computer/keylog';
  const entries2: KeyLogEntry[] = Array.from({ length: 5 }, (_, i) => ({ v: 1, kind: 'ohttp-key', value: 'k' + i, at: '2026-12-20T00:00:00Z' }));
  const head2 = { v: 1, log: 'r0-key-log', size: 5, root: logRoot(entries2), at: '2026-12-20T00:00:00Z', signer: '0x0', signature: '0x' } as KeyLogHead;
  const sk = bytesToHex(randomBytes(32));
  const now = 1_800_000_000;
  it('a standard cosignature verifies against r0\'s checkpoint body, and only there', () => {
    const c = stdCosign(sk, 'witness.example/w1', ORIGIN, 5, head2.root, now);
    expect(validStdCosig(c)).toBe(true);
    expect(c.line.startsWith('\u2014 witness.example/w1 ')).toBe(true);
    expect(viewCosig(c, ORIGIN)).toEqual({ witness: 'witness.example/w1', publicKey: witnessPublicKey(sk), size: 5, root: head2.root, time: now });
    expect(viewCosig(c, 'other.example/log')).toBeUndefined();          // another log's checkpoint
    expect(viewCosig({ ...c, time: now + 1 }, ORIGIN)).toBeUndefined(); // time must be the signed one
    expect(viewCosig({ ...c, size: 4 }, ORIGIN)).toBeUndefined();
    expect(viewCosig(c, undefined)).toBeUndefined();                    // no checkpoints published: not accepted
    expect(validStdCosig({ ...c, extra: 1 })).toBe(false);
  });
  it('witnessCheck: a pinned standard witness passes on the same log and fails on a contradicting one', () => {
    const vkey = stdWitnessVkey(sk, 'witness.example/w1');
    const trusted = parseWitnesses(vkey);
    expect(trusted[0]).toEqual({ name: 'witness.example/w1', publicKey: witnessPublicKey(sk), vkey });
    const good = stdCosign(sk, 'witness.example/w1', ORIGIN, 5, head2.root, now);
    expect(witnessCheck({ head: head2, entries: entries2, cosigs: [good], trusted, now: now * 1000, origin: ORIGIN }).status).toBe('pass');
    const other = entries2.slice(0, 3).concat([{ v: 1, kind: 'ohttp-key', value: 'planted', at: '2026-12-20T00:00:00Z' }]);
    const contra = stdCosign(sk, 'witness.example/w1', ORIGIN, 4, logRoot(other), now);
    expect(witnessCheck({ head: head2, entries: entries2, cosigs: [contra], trusted, now: now * 1000, origin: ORIGIN }).status).toBe('fail');
    // r0's own format by the same key does not count for a witness pinned by its standard key, and the reverse
    const v1 = cosign(sk, 'w1', 5, head2.root, now);
    expect(witnessCheck({ head: head2, entries: entries2, cosigs: [v1], trusted, now: now * 1000, origin: ORIGIN }).status).toBe('warn');
    expect(() => parseWitnesses('witness.example/w1+00000000+AAAA')).toThrow(/bad witness key/);
  });
});

describe('review 69a', async () => {
  const { stdCosign, stdWitnessVkey, viewCosig, KEYLOG_ORIGIN } = await import('../src/witness.ts');
  const { checkpointCheck } = await import('../src/checkpointCheck.ts');
  const { signNote, checkpointText, encodeVkey, SIG_ED25519, validName } = await import('../src/note.ts');
  const { ed25519 } = await import('@noble/curves/ed25519.js');
  const { consistencyProof, entryLeaf, rootOf } = await import('../src/tlog.ts');
  const E = (n: number): KeyLogEntry[] => Array.from({ length: n }, (_, i) => ({ v: 1, kind: 'ohttp-key', value: 'k' + i, at: '2026-12-20T00:00:00Z' }));
  it('a bad origin never throws; a line carrying extra text is not accepted', () => {
    const sk = bytesToHex(randomBytes(32));
    const es = E(3); const root = logRoot(es);
    const c = stdCosign(sk, 'w.example/1', KEYLOG_ORIGIN, 3, root, 1_800_000_000);
    expect(viewCosig(c, 'bad origin')).toBeUndefined();
    const trusted = parseWitnesses(stdWitnessVkey(sk, 'w.example/1'));
    const head = { v: 1, log: 'r0-key-log', size: 3, root, at: '', signer: '', signature: '' } as KeyLogHead;
    expect(() => witnessCheck({ head, entries: es, cosigs: [c], trusted, origin: 'bad origin', now: 1_800_000_000_000 })).not.toThrow();
    expect(viewCosig({ ...c, line: c.line + '\n' }, KEYLOG_ORIGIN)).toBeUndefined();
    expect(validName('a\u0085b')).toBe(false);
    expect(validName('a\ud800b')).toBe(false);
    expect(validName('a\ud83d\ude00b')).toBe(true);
  });
  it('checkpoint: newer must be proven to extend the log, older fails', () => {
    const sk = ed25519.utils.randomSecretKey();
    const vkey = encodeVkey('o.example/log', SIG_ED25519, ed25519.getPublicKey(sk));
    const all = [...E(5), { v: 1, kind: 'checkpoint-key', value: vkey, at: '2026-12-20T00:00:00Z' } as KeyLogEntry];
    const seen = all.slice(0, 4).concat([all[5]]); // the client's view must contain the key: use a log where it is early
    const log2 = [all[5], ...E(6)];
    const cp = (n: number, root: Uint8Array) => signNote(checkpointText('o.example/log', n, root), 'o.example/log', sk);
    const leaves = log2.map(entryLeaf);
    const newer = cp(7, rootOf(leaves));
    expect(checkpointCheck({ note: newer, vkey, entries: log2.slice(0, 4), by: 't' }).status).toBe('fail'); // no proof
    expect(checkpointCheck({ note: newer, vkey, entries: log2.slice(0, 4), by: 't', proof: consistencyProof(4, leaves) }).status).toBe('pass');
    const forked = cp(7, new Uint8Array(32));
    expect(checkpointCheck({ note: forked, vkey, entries: log2.slice(0, 4), by: 't', proof: consistencyProof(4, leaves) }).status).toBe('fail');
    expect(checkpointCheck({ note: cp(3, rootOf(leaves.slice(0, 3))), vkey, entries: log2.slice(0, 4), by: 't' }).status).toBe('fail');
    void seen;
  });
});
