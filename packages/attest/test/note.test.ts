// Item 67/68: standard transparency-log note formats, checked against the specification's own example.
import { describe, it, expect } from 'vitest';
import { parseVkey, parseNote, verifyNoteSig, encodeVkey, signNote, checkpointText, parseCheckpoint, cosignCheckpoint, verifyCosignature, SIG_ED25519, SIG_COSIGN_ED25519 } from '../src/note.ts';
import { ed25519 } from '@noble/curves/ed25519.js';

const SPEC_VKEY = 'example.com/foo+530d903a+AekyeRrm56hApGFkyQR4ZCbV54Id2LKaANYcrnKv3U2k';
const SPEC_NOTE = 'This is an example message.\n\n\u2014 example.com/foo Uw2QOkn8srV1yJGh2VYRlL1Tnagv1YEq6TfXppzi2ONncAlTgK7Ztg1ERYNZXsYjOBH3mFXmRKuwHjG1Yu72IneyaQM=\n';

describe('signed note (C2SP)', () => {
  it('verifies the specification example', () => {
    const v = parseVkey(SPEC_VKEY)!;
    expect(v).toBeTruthy();
    expect(v.type).toBe(SIG_ED25519);
    const n = parseNote(SPEC_NOTE)!;
    expect(n.text).toBe('This is an example message.\n');
    expect(verifyNoteSig(n, v)).toBe('ok');
    expect(verifyNoteSig(parseNote(SPEC_NOTE.replace('example message', 'example massage'))!, v)).toBe('bad');
  });
  it('rejects malformed vkeys and notes', () => {
    expect(parseVkey(SPEC_VKEY.replace('530d903a', '530d903b'))).toBeUndefined(); // key ID must match
    expect(parseVkey('a b+530d903a+AekyeRrm56hApGFkyQR4ZCbV54Id2LKaANYcrnKv3U2k')).toBeUndefined();
    expect(parseNote('no blank line\n\u2014 x AAAAAAA=\n')).toBeUndefined();
    expect(parseNote('text\n\n- x AAAAAAAA\n')).toBeUndefined();
    expect(parseNote('text\n\n\u2014 x AAAAAAA\n')).toBeUndefined(); // non-canonical base64
    expect(parseNote('te\u0001xt\n\n\u2014 x AAAAAAAA\n')).toBeUndefined();
  });
  it('vkeys whose base64 contains "+" parse', () => {
    for (let i = 0; i < 40; i++) {
      const pub = ed25519.getPublicKey(ed25519.utils.randomSecretKey());
      const v = encodeVkey('r0.example/log', SIG_ED25519, pub);
      expect(parseVkey(v)?.publicKey).toEqual(pub);
    }
  });
  it('round trip: own key, unknown keys ignored', () => {
    const sk = ed25519.utils.randomSecretKey();
    const v = parseVkey(encodeVkey('r0.example/log', SIG_ED25519, ed25519.getPublicKey(sk)))!;
    const s = signNote('hello\n', 'r0.example/log', sk);
    const other = signNote('hello\n', 'someone.else/k', ed25519.utils.randomSecretKey()).split('\n\n')[1];
    const both = s + other;
    expect(verifyNoteSig(parseNote(both)!, v)).toBe('ok');
    expect(verifyNoteSig(parseNote(signNote('hello\n', 'someone.else/k', sk))!, v)).toBe('none');
  });
});

describe('checkpoints and cosignatures (C2SP)', () => {
  const root = new Uint8Array(32).map((_, i) => i);
  it('checkpoint body format and parsing', () => {
    const t = checkpointText('app.r0.computer/keylog', 42, root);
    expect(t).toBe('app.r0.computer/keylog\n42\nAAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\n');
    expect(parseCheckpoint(t)).toEqual({ origin: 'app.r0.computer/keylog', size: 42, root, extensions: [] });
    expect(parseCheckpoint('o\n042\nAAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\n')).toBeUndefined();
    expect(parseCheckpoint('o\n1\nAAEC\n')).toBeUndefined();
    expect(parseCheckpoint('o\n9999999999999999\nAAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\n')).toBeUndefined(); // review 96c: above 2^53
    expect(parseCheckpoint('o\n9007199254740991\nAAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\n')?.size).toBe(Number.MAX_SAFE_INTEGER);
  });
  it('Ed25519 cosignature: 8-byte big-endian time, signs "cosignature/v1\\ntime T\\n" + body', () => {
    const body = checkpointText('app.r0.computer/keylog', 7, root);
    const wsk = ed25519.utils.randomSecretKey();
    const w = parseVkey(encodeVkey('witness.example/w1', SIG_COSIGN_ED25519, ed25519.getPublicKey(wsk)))!;
    const line = cosignCheckpoint(body, 'witness.example/w1', wsk, 1679315147);
    const raw = Uint8Array.from(atob(line.split(' ')[2].trim()), (c) => c.charCodeAt(0));
    expect(raw.length).toBe(4 + 8 + 64);
    expect([...raw.slice(4, 12)]).toEqual([0, 0, 0, 0, 0x64, 0x18, 0x50, 0xcb]); // 1679315147 big-endian
    expect(ed25519.verify(raw.slice(12), new TextEncoder().encode(`cosignature/v1\ntime 1679315147\n${body}`), w.publicKey)).toBe(true);
    const lsk = ed25519.utils.randomSecretKey();
    const note = signNote(body, 'app.r0.computer/keylog', lsk) + line;
    expect(verifyCosignature(parseNote(note)!, w)).toEqual({ time: 1679315147 });
    const forged = signNote(checkpointText('app.r0.computer/keylog', 8, root), 'app.r0.computer/keylog', lsk) + line;
    expect(verifyCosignature(parseNote(forged)!, w)).toBe('bad');
  });
});
