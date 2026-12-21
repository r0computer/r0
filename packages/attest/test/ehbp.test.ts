import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { deriveResponseKeys, computeNonce, ResponseOpener, sealRequest, openRequest, responseSealer, EhbpError } from '../src/ehbp.ts';
import { xwing, dhkemX25519, KEM_XWING, KEM_DHKEM_X25519 } from '../src/hpke.ts';
import { hexToBytes, bytesToHex, enc, dec, randomBytes, concat } from '../src/bytes.ts';

// Conformance vectors of the protocol (MIT, tests/fixtures/ehbp).
const vectors: any[] = JSON.parse(readFileSync(new URL('../../../tests/fixtures/ehbp/crypto.json', import.meta.url), 'utf8'));
const h = hexToBytes;

describe('EHBP conformance vectors', () => {
  for (const v of vectors.filter((x) => x.operation === 'derive_keys')) {
    it(v.id, () => {
      const run = () => { const k = deriveResponseKeys(h(v.inputs.exportedSecret), h(v.inputs.requestEnc), h(v.inputs.responseNonce)); return bytesToHex(concat(k.key, k.nonceBase)); };
      if (v.expect.outcome === 'ok') expect(run()).toBe(v.expect.body_hex); else expect(run).toThrow();
    });
  }
  for (const v of vectors.filter((x) => x.operation === 'compute_nonce')) {
    it(v.id, () => expect(bytesToHex(computeNonce(h(v.inputs.nonceBase), BigInt('0x' + v.inputs.seqHex)))).toBe(v.expect.body_hex));
  }
  for (const v of vectors.filter((x) => x.operation === 'decrypt_response' || x.operation === 'decrypt_response_streaming')) {
    it(v.id, () => {
      const body = h(v.inputs.encryptedResponse);
      const out: Uint8Array[] = [];
      let err: unknown;
      try {
        const o = new ResponseOpener(h(v.inputs.exportedSecret), h(v.inputs.requestEnc), h(v.inputs.responseNonce));
        const sizes: number[] = v.chunking ?? [body.length];
        let off = 0, i = 0;
        while (off < body.length) { const n = sizes[Math.min(i++, sizes.length - 1)] || body.length; out.push(...o.push(body.subarray(off, off + n))); off += n; }
        out.push(...o.push(new Uint8Array(), true));
      } catch (e) { err = e; }
      if (v.expect.outcome === 'ok') { expect(err).toBeUndefined(); expect(bytesToHex(concat(...out))).toBe(v.expect.body_hex); }
      else {
        expect(err).toBeInstanceOf(EhbpError);
        if (v.expect.bytes_emitted_before_error !== undefined) expect(concat(...out).length).toBe(v.expect.bytes_emitted_before_error);
      }
    });
  }
});

describe('EHBP request/response round trip', () => {
  for (const [name, kem, id] of [['X-Wing (post-quantum hybrid)', xwing, KEM_XWING], ['X25519', dhkemX25519(), KEM_DHKEM_X25519]] as const) {
    it(name, () => {
      const kp = kem.keypair(randomBytes(32));
      const msg = enc.encode(JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'x'.repeat(40_000) }] }));
      const s = sealRequest(id, kp.pk, msg);
      expect(s.encHex.length).toBe(kem.encLen * 2);
      expect(dec.decode(s.body)).not.toContain('xxxx');
      const req = openRequest(id, kp.sk, s.encHex, s.body);
      expect(dec.decode(req.plaintext)).toBe(dec.decode(msg));
      const rs = responseSealer(req);
      const wire = concat(rs.seal(enc.encode('data: one\n\n')), new Uint8Array(4) /* empty frame */, rs.seal(enc.encode('data: two\n\n')));
      const o = s.responseOpener(rs.nonceHex);
      const pts = [...o.push(wire.subarray(0, 7)), ...o.push(wire.subarray(7)), ...o.push(new Uint8Array(), true)];
      expect(pts.map((p) => dec.decode(p)).join('')).toBe('data: one\n\ndata: two\n\n');
    });
  }
  it('rejects a tampered response, a wrong key and a missing nonce', () => {
    const kp = xwing.keypair(randomBytes(32));
    const s = sealRequest(KEM_XWING, kp.pk, enc.encode('hi'));
    const req = openRequest(KEM_XWING, kp.sk, s.encHex, s.body);
    const rs = responseSealer(req);
    const f = rs.seal(enc.encode('answer')); f[10] ^= 1;
    expect(() => s.responseOpener(rs.nonceHex).push(f, true)).toThrow(EhbpError);
    expect(() => s.responseOpener(null)).toThrow(/Ehbp-Response-Nonce/);
    const other = xwing.keypair(randomBytes(32));
    expect(() => openRequest(KEM_XWING, other.sk, s.encHex, s.body)).toThrow();
    expect(() => sealRequest(KEM_XWING, kp.pk.slice(1), enc.encode('x'))).toThrow(/wrong length/);
  });
});
