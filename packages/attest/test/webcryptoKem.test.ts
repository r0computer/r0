// Item 119: vectors made by the browser's own WebCrypto (Chromium 'MLKEM768-X25519' and 'ML-KEM-768', a separate
// implementation from the library r0 forked), recorded by tests/browser/pqnative.mjs --record. r0 must derive the
// browser's public key from the browser's seed and open the browser's ciphertext to the browser's secret.
// The live, both-directions check is the browser test itself.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { ml_kem768 } from '@r0computer/post-quantum/ml-kem.js';
import { xwing } from '../src/hpke.ts';
import { bytesToHex, hexToBytes } from '../src/bytes.ts';

const v = JSON.parse(fs.readFileSync(new URL('./fixtures/webcrypto-kem-vectors.json', import.meta.url), 'utf8'));
const impl = {
  'MLKEM768-X25519': { keypair: (s: Uint8Array) => xwing.keypair(s), decap: (c: Uint8Array, sk: Uint8Array) => xwing.decap(c, sk) },
  'ML-KEM-768': { keypair: (s: Uint8Array) => { const k = ml_kem768.keygen(s); return { pk: k.publicKey, sk: k.secretKey }; }, decap: (c: Uint8Array, sk: Uint8Array) => ml_kem768.decapsulate(c, sk) },
} as const;

describe('browser WebCrypto KEM vectors', () => {
  for (const name of Object.keys(impl) as (keyof typeof impl)[]) {
    it(`${name}: same public key from the seed, same secret from the ciphertext`, () => {
      const list = v.kems[name];
      expect(list.length).toBeGreaterThanOrEqual(6);
      for (const t of list) {
        const k = impl[name].keypair(hexToBytes(t.seed));
        expect(bytesToHex(k.pk)).toBe(t.pk);
        expect(bytesToHex(impl[name].decap(hexToBytes(t.ct), k.sk))).toBe(t.ss);
      }
    });
    it(`${name}: a changed ciphertext opens to exactly what the browser answered (review 120)`, () => {
      let n = 0;
      for (const t of v.kems[name]) {
        const k = impl[name].keypair(hexToBytes(t.seed));
        for (const x of t.tampered) {
          const got = bytesToHex(impl[name].decap(hexToBytes(x.ct), k.sk));
          expect(got).not.toBe(t.ss);
          expect(got).toBe(x.ss);
          n++;
        }
      }
      // The hybrid has a change in each part per vector (ML-KEM and X25519).
      expect(n).toBe(v.kems[name].length * (name === 'MLKEM768-X25519' ? 2 : 1));
    });
  }
});
