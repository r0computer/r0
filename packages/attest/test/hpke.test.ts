import { describe, it, expect } from 'vitest';
import { CipherSuite, DhkemX25519HkdfSha256, HkdfSha256, Aes128Gcm } from '@hpke/core';
import { Chacha20Poly1305 } from '@hpke/chacha20poly1305';
import { setupSender, setupReceiver, dhkemX25519, xwing, KEM_XWING } from '../src/hpke.ts';
import { enc, dec, randomBytes, bytesToHex } from '../src/bytes.ts';

const ab = (u: Uint8Array) => u.slice().buffer as ArrayBuffer;
const info = enc.encode('message/bhttp request\0hdr');
const aad = enc.encode('final');

describe('HPKE base mode (own key schedule)', () => {
  for (const [aeadId, aead] of [[1, new Aes128Gcm()], [3, new Chacha20Poly1305()]] as const) {
    const suite = new CipherSuite({ kem: new DhkemX25519HkdfSha256(), kdf: new HkdfSha256(), aead });
    it(`interoperates with the independent HPKE library both ways (aead ${aeadId})`, async () => {
      const seed = randomBytes(32);
      const theirs = await suite.kem.deriveKeyPair(ab(seed));
      const mine = dhkemX25519().keypair(seed);
      expect(bytesToHex(new Uint8Array(await suite.kem.serializePublicKey(theirs.publicKey)))).toBe(bytesToHex(mine.pk)); // DeriveKeyPair agrees
      // theirs -> mine
      const s = await suite.createSenderContext({ recipientPublicKey: theirs.publicKey, info: ab(info) });
      const ct = new Uint8Array(await s.seal(ab(enc.encode('hello')), ab(aad)));
      const r = setupReceiver(dhkemX25519(), aeadId, new Uint8Array(s.enc), mine.sk, info);
      expect(dec.decode(r.open(ct, aad))).toBe('hello');
      expect(bytesToHex(r.export(enc.encode('message/bhttp response'), 16))).toBe(bytesToHex(new Uint8Array(await s.export(ab(enc.encode('message/bhttp response')), 16))));
      // mine -> theirs, two messages (sequence numbers)
      const m = setupSender(dhkemX25519(), aeadId, mine.pk, info);
      const c1 = m.ctx.seal(enc.encode('one')), c2 = m.ctx.seal(enc.encode('two'), aad);
      const rc = await suite.createRecipientContext({ recipientKey: theirs.privateKey, enc: ab(m.enc), info: ab(info) });
      expect(dec.decode(new Uint8Array(await rc.open(ab(c1))))).toBe('one');
      expect(dec.decode(new Uint8Array(await rc.open(ab(c2), ab(aad))))).toBe('two');
    });
  }
});

describe('X-Wing (X25519 + ML-KEM-768)', () => {
  it('has the sizes of the X-Wing draft and round-trips', () => {
    const k = xwing.keypair(randomBytes(32));
    expect(k.pk.length).toBe(1216);
    expect(xwing.id).toBe(KEM_XWING);
    const s = setupSender(xwing, 1, k.pk, info);
    expect(s.enc.length).toBe(1120);
    const ct = s.ctx.seal(enc.encode('post-quantum hello'), aad);
    const r = setupReceiver(xwing, 1, s.enc, k.sk, info);
    expect(dec.decode(r.open(ct, aad))).toBe('post-quantum hello');
    expect(bytesToHex(r.export(enc.encode('x'), 32))).toBe(bytesToHex(s.ctx.export(enc.encode('x'), 32)));
  });
  it('is deterministic from a seed and refuses the wrong key, info or tampering', () => {
    const seed = randomBytes(32);
    expect(bytesToHex(xwing.keypair(seed).pk)).toBe(bytesToHex(xwing.keypair(seed).pk));
    const k = xwing.keypair(seed), other = xwing.keypair(randomBytes(32));
    const s = setupSender(xwing, 1, k.pk, info);
    const ct = s.ctx.seal(enc.encode('x'));
    expect(() => setupReceiver(xwing, 1, s.enc, other.sk, info).open(ct)).toThrow();
    expect(() => setupReceiver(xwing, 1, s.enc, k.sk, enc.encode('other')).open(ct)).toThrow();
    const bad = s.enc.slice(); bad[5] ^= 1; // ML-KEM implicit rejection: a different key, so decryption fails
    expect(() => setupReceiver(xwing, 1, bad, k.sk, info).open(ct)).toThrow();
    expect(() => setupSender(xwing, 1, k.pk.slice(1), info)).toThrow(/public key length/);
  });
});
