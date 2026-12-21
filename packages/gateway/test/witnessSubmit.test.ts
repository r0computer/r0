// Item 69: r0 submits checkpoints to witnesses with add-checkpoint; tested against a witness written from the spec.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ed25519 } from '@noble/curves/ed25519.js';
import { KeyLog } from '../src/keyLog.ts';
import { WitnessSubmitter, parseTargets, addCheckpointBody } from '../src/witnessSubmit.ts';
import { encodeVkey, parseVkey, parseNote, verifyNoteSig, parseCheckpoint, cosignCheckpoint, unbase64, SIG_ED25519, SIG_COSIGN_ED25519 } from '../../attest/src/note.ts';
import { verifyConsistency } from '../../attest/src/tlog.ts';
import { bytesToHex } from '../../attest/src/bytes.ts';
import { stdCosign } from '../../attest/src/witness.ts';

const ORIGIN = 'test.example/keylog';

/** A minimal witness following the add-checkpoint rules: 404 unknown origin, 403 bad log signature, 400 old > size,
 *  409 (with its size) when old differs from what it cosigned, 422 bad proof, 200 with a cosignature line. */
function makeWitness(logVkey: string, now: () => number, misbehave?: 'claims-larger') {
  const sk = ed25519.utils.randomSecretKey();
  const name = 'witness.example/w1';
  const vkey = encodeVkey(name, SIG_COSIGN_ED25519, ed25519.getPublicKey(sk));
  let size = 0, root: Uint8Array = new Uint8Array(32);
  const calls: number[] = [];
  const fetchImpl = (async (_url: string, init: any) => {
    const text: string = init.body;
    const blank = text.indexOf('\n\n');
    const head = text.slice(0, blank).split('\n');
    const m = /^old (0|[1-9]\d*)$/.exec(head[0]);
    const note = parseNote(text.slice(blank + 2));
    if (!m || !note) return new Response('bad', { status: 400 });
    const cp = parseCheckpoint(note.text)!;
    if (cp.origin !== ORIGIN) return new Response('', { status: 404 });
    if (verifyNoteSig(note, parseVkey(logVkey)!) !== 'ok') return new Response('', { status: 403 });
    const old = Number(m[1]);
    calls.push(old);
    if (old > cp.size) return new Response('', { status: 400 });
    if (misbehave === 'claims-larger') return new Response('999\n', { status: 409, headers: { 'content-type': 'text/x.tlog.size' } });
    if (old !== size) return new Response(`${size}\n`, { status: 409, headers: { 'content-type': 'text/x.tlog.size' } });
    const proof = head.slice(1).map((l) => unbase64(l)!);
    if (old === 0 ? proof.length !== 0 : !verifyConsistency(old, cp.size, root, cp.root, proof)) return new Response('', { status: 422 });
    size = cp.size; root = cp.root;
    return new Response(cosignCheckpoint(note.text, name, sk, Math.floor(now() / 1000)), { status: 200 });
  }) as typeof fetch;
  return { vkey, fetchImpl, calls, sk, state: () => ({ size }) };
}

function makeLog(now: () => number) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0ws-')), 'kl.json');
  const l = new KeyLog(file, { address: '0x0', sign: async () => '0x' }, now);
  const secret = ed25519.utils.randomSecretKey();
  l.checkpointSigner = { origin: ORIGIN, secret };
  return { l, vkey: encodeVkey(ORIGIN, SIG_ED25519, ed25519.getPublicKey(secret)) };
}

describe('witness submission (item 69)', () => {
  it('submits, stores the verified cosignature, sends consistency proofs as the log grows, skips when up to date', async () => {
    let clock = 1_800_000_000_000; const now = () => clock;
    const { l, vkey } = makeLog(now);
    for (let i = 0; i < 5; i++) l.add('ohttp-key', 'k' + i);
    const w = makeWitness(vkey, now);
    const s = new WitnessSubmitter(l, [{ url: 'https://w.example', vkey: w.vkey }], w.fetchImpl, now);
    expect(await s.round()).toEqual([{ url: 'https://w.example', result: 'cosigned size 5' }]);
    expect(l.cosignatures().filter((c) => c.v === 2 && c.size === 5)).toHaveLength(1);
    expect((await s.round())[0].result).toBe('up to date');
    for (let i = 5; i < 13; i++) l.add('ohttp-key', 'k' + i);
    clock += 60_000;
    expect((await s.round())[0].result).toBe('cosigned size 13');
    expect(w.calls).toEqual([0, 5]); // the second call proved 5 -> 13
  });

  it('a 409 with a smaller size retries once from there; a witness claiming a larger tree is reported, not followed', async () => {
    let clock = 1_800_000_000_000; const now = () => clock;
    const { l, vkey } = makeLog(now);
    for (let i = 0; i < 4; i++) l.add('ohttp-key', 'k' + i);
    const w = makeWitness(vkey, now);
    await new WitnessSubmitter(l, [{ url: 'https://w.example', vkey: w.vkey }], w.fetchImpl, now).round(); // witness at 4
    for (let i = 4; i < 9; i++) l.add('ohttp-key', 'k' + i);
    clock += 1000;
    const fresh = new WitnessSubmitter(l, [{ url: 'https://w.example', vkey: w.vkey }], w.fetchImpl, now); // restarted: knows nothing
    expect((await fresh.round())[0].result).toBe('cosigned size 9');
    expect(w.calls.slice(-2)).toEqual([0, 4]);
    const bad = makeWitness(vkey, now, 'claims-larger');
    expect((await new WitnessSubmitter(l, [{ url: 'https://b.example', vkey: bad.vkey }], bad.fetchImpl, now).round())[0].result).toMatch(/larger than the log/);
  });

  it('cosignatures by another key, or not for this checkpoint, are not stored', async () => {
    const clock = 1_800_000_000_000; const now = () => clock;
    const { l } = makeLog(now);
    l.add('ohttp-key', 'a'); l.add('ohttp-key', 'b');
    const real = makeWitness('x', now);
    const otherSk = bytesToHex(ed25519.utils.randomSecretKey());
    const wrongKey = (async () => new Response(stdCosign(otherSk, 'witness.example/w1', ORIGIN, 2, (await l.head()).root, clock / 1000).line, { status: 200 })) as unknown as typeof fetch;
    expect((await new WitnessSubmitter(l, [{ url: 'https://w.example', vkey: real.vkey }], wrongKey, now).round())[0].result).toBe('no valid cosignature in the answer');
    expect(l.cosignatures()).toHaveLength(0);
  });

  it('configuration and request format', () => {
    const v = encodeVkey('witness.example/w1', SIG_COSIGN_ED25519, ed25519.getPublicKey(ed25519.utils.randomSecretKey()));
    expect(parseTargets(`https://w.example/sub/|${v}`)).toEqual([{ url: 'https://w.example/sub', vkey: v }]);
    expect(parseTargets('')).toEqual([]);
    expect(() => parseTargets(`http://w.example|${v}`)).toThrow(/https/);
    expect(() => parseTargets('https://w.example|nope')).toThrow();
    expect(addCheckpointBody(3, [new Uint8Array(32)], 'o\n5\nR=\n\n— o sig\n')).toBe('old 3\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n\no\n5\nR=\n\n— o sig\n');
  });
});

describe('review 69a', () => {
  it('does not follow redirects and reads at most 20 kB of an answer', async () => {
    const clock = 1_800_000_000_000; const now = () => clock;
    const { l } = makeLog(now);
    l.add('ohttp-key', 'a');
    const v = encodeVkey('witness.example/w1', SIG_COSIGN_ED25519, ed25519.getPublicKey(ed25519.utils.randomSecretKey()));
    let init: any;
    let pulled = 0;
    const huge = (async (_u: string, i: any) => {
      init = i;
      const body = new ReadableStream({ pull(c) { pulled += 65536; c.enqueue(new Uint8Array(65536).fill(65)); if (pulled > 50_000_000) c.close(); } });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const r = await new WitnessSubmitter(l, [{ url: 'https://w.example', vkey: v }], huge, now).round();
    expect(r[0].result).toBe('no valid cosignature in the answer');
    expect(init.redirect).toBe('error');
    expect(pulled).toBeLessThan(1_000_000);
  });
});
