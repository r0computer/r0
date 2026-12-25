// NIGHT-2h: the forms of one wallet signature tried at unlock.
import { describe, it, expect } from 'vitest';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sigForms } from '../src/lib/vault.ts';

const N = secp256k1.Point.CURVE().n;
const d = 'ab'.repeat(32), s = '11'.repeat(32);
describe('NIGHT-2h signature forms', () => {
  it('as given first; v both ways, case, and the other s with v flipped', () => {
    const f = sigForms('0x' + d + s + '1b');
    expect(f[0]).toBe('0x' + d + s + '1b');
    expect(f).toContain('0x' + d + s + '00');
    expect(f).toContain('0x' + (d + s + '1b').toUpperCase());
    const s2 = (N - BigInt('0x' + s)).toString(16).padStart(64, '0');
    expect(f).toContain('0x' + d + s2 + '1c');
    expect(f).toContain('0x' + d + s2 + '01');
    expect(f).not.toContain('0x' + d + s2 + '1b'); // flipping s without v is a different signature
    expect(new Set(f).size).toBe(f.length);
  });
  it('every form is the same signature: it recovers the same signer', () => {
    const sk = secp256k1.utils.randomSecretKey();
    const h = new Uint8Array(32).fill(7);
    const rs = secp256k1.sign(h, sk, { prehash: false, format: 'recovered' }); // recovery byte, r, s
    const want = secp256k1.getPublicKey(sk);
    const hx = (u: Uint8Array) => Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
    const hex = '0x' + hx(rs.slice(1)) + (27 + rs[0]).toString(16);
    for (const f of sigForms(hex)) {
      const x = f.slice(2).toLowerCase();
      const v = parseInt(x.slice(128), 16);
      const b = new Uint8Array(65); b[0] = v >= 27 ? v - 27 : v; b.set(x.slice(0, 128).match(/../g)!.map((y) => parseInt(y, 16)), 1);
      expect(secp256k1.recoverPublicKey(b, h, { prehash: false })).toEqual(want);
    }
  });
  it('other lengths (smart accounts) and odd v: as given, at most case', () => {
    expect(sigForms('0x' + 'ab'.repeat(100))).toEqual(['0x' + 'ab'.repeat(100)]);
    const odd = '0x' + d + s + '05';
    expect(sigForms(odd)).toEqual([odd, '0x' + (d + s + '05').toUpperCase()]);
  });
});
