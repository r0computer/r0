import { describe, it, expect } from 'vitest';
import { verifyMessage, recoverMessageAddress } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { verifyEthMessage, recoverEthSigner } from '../src/ethSig.ts';

// NIGHT-1ah: the light check must give the same answer as viem's verifyMessage in every case the device meets.
const N = secp256k1.Point.CURVE().n;
const flipS = (sig: string) => { // the same signature with s -> n - s and the other recovery bit (a "high-s" twin)
  const s = BigInt('0x' + sig.slice(66, 130)); const v = parseInt(sig.slice(130), 16);
  return sig.slice(0, 66) + (N - s).toString(16).padStart(64, '0') + (v === 27 ? '1c' : '1b');
};

describe('ethSig (NIGHT-1ah)', () => {
  it('agrees with viem on good, wrong and damaged signatures', async () => {
    for (let i = 0; i < 12; i++) {
      const acct = privateKeyToAccount(generatePrivateKey());
      const other = privateKeyToAccount(generatePrivateKey());
      const msgs: any[] = ['r0 key log head ' + i, '', 'ünïcode ✓ ' + i, { raw: ('0x' + 'ab'.repeat(32)) as `0x${string}` }, { raw: new Uint8Array([1, 2, 3, i]) }];
      for (const message of msgs) {
        const sig = await acct.signMessage({ message });
        const cases: [string, string][] = [
          [acct.address, sig], [acct.address.toLowerCase(), sig], [other.address, sig],
          [acct.address, sig.slice(0, -2) + (sig.endsWith('1b') ? '1c' : '1b')], // other recovery bit
          [acct.address, sig.slice(0, 10) + (sig[10] === '0' ? '1' : '0') + sig.slice(11)], // damaged r
          [acct.address, sig.slice(0, -2) + '00'], [acct.address, sig.slice(0, -2) + '01'], // 0/1 form of v
          [acct.address, flipS(sig)],
        ];
        for (const [address, s] of cases) {
          const want = await verifyMessage({ address: address as `0x${string}`, message, signature: s as `0x${string}` }).catch(() => false);
          expect(verifyEthMessage(address, message, s), `${address} ${s}`).toBe(want);
        }
        expect(recoverEthSigner(message, sig)).toBe((await recoverMessageAddress({ message, signature: sig })).toLowerCase());
      }
    }
  });

  it('refuses what does not decode', () => {
    const a = '0x' + '11'.repeat(20);
    for (const s of ['', '0x', '0x' + '00'.repeat(64), '0x' + '00'.repeat(65), '0x' + 'ab'.repeat(64) + '1d', '0x' + 'zz'.repeat(65), '0x' + 'ab'.repeat(66)]) expect(verifyEthMessage(a, 'm', s)).toBe(false);
    expect(verifyEthMessage('not an address', 'm', '0x' + 'ab'.repeat(64) + '1b')).toBe(false);
    expect(verifyEthMessage(a, { raw: '0xabc' }, '0x' + 'ab'.repeat(64) + '1b')).toBe(false); // odd hex: no signer
  });
});
