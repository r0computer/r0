// Item 56: r0's hybrid post-quantum HPKE (KEM 0x647a, X25519 + ML-KEM-768) against the IETF hpke-pq working group's
// published test vectors (draft-ietf-hpke-pq, "MLKEM768-X25519"). The vectors file is not part of this repository
// (its licence is not stated), so this test runs only when given one:
//   curl -sSfLo /tmp/hpke-pq-vectors.json https://raw.githubusercontent.com/hpkewg/hpke-pq/main/test-vectors.json
//   R0_HPKE_PQ_VECTORS=/tmp/hpke-pq-vectors.json npx vitest run packages/attest/test/hpkePqVectors.test.ts
// It checks the receiving side completely: public key from the secret key, decapsulation, key schedule, every
// encryption in the vector and every export. (The sending side needs the vector's fixed randomness, which the
// library's encapsulation does not take; it is covered by round trips in hpke.test.ts.)
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { ml_kem768_x25519 } from '@r0computer/post-quantum/hybrid.js';
import { xwing, setupReceiver, KEM_XWING } from '../src/hpke.ts';
import { bytesToHex, hexToBytes } from '../src/bytes.ts';

const file = process.env.R0_HPKE_PQ_VECTORS;
const vectors: any[] = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
// r0's key schedule is HKDF-SHA256 (KDF 1) in base mode (0); the AEADs are the ones r0 can use.
const ours = vectors.filter((v) => v.kem_id === KEM_XWING && v.kdf_id === 1 && v.mode === 0 && [1, 2, 3].includes(v.aead_id));

describe.skipIf(!file)('hpke-pq working group vectors, MLKEM768-X25519 (0x647a)', () => {
  it('the file has at least one vector r0 can check', () => { expect(ours.length).toBeGreaterThan(0); });
  for (const v of ours) {
    it(`KEM 0x647a, KDF ${v.kdf_id}, AEAD ${v.aead_id}: key, shared secret, ${v.encryptions?.length ?? 0} encryptions, ${v.exports?.length ?? 0} exports`, () => {
      const sk = hexToBytes(v.skRm);
      const pk = (ml_kem768_x25519 as any).getPublicKey ? (ml_kem768_x25519 as any).getPublicKey(sk) : xwing.keypair(sk).pk;
      expect(bytesToHex(pk)).toBe(v.pkRm);
      expect(bytesToHex(xwing.decap(hexToBytes(v.enc), sk))).toBe(v.shared_secret);
      const ctx = setupReceiver(xwing, v.aead_id, hexToBytes(v.enc), sk, hexToBytes(v.info));
      for (const e of v.encryptions ?? []) expect(bytesToHex(ctx.open(hexToBytes(e.ct), hexToBytes(e.aad)))).toBe(e.pt);
      for (const x of v.exports ?? []) expect(bytesToHex(ctx.export(hexToBytes(x.exporter_context), x.L))).toBe(x.exported_value);
    });
  }
});
