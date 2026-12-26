import { describe, it, expect } from 'vitest';
import { parseKey } from '../src/lib/wallet.ts';

const K = 'ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
describe('NIGHT-2q: private keys as they are pasted', () => {
  it('quotes, labels, invisible characters and wrapped lines give the key', () => {
    for (const t of [`"0x${K}"`, `'${K}'`, '`' + K + '`', `Private key: 0x${K}`, `private_key=${K}`, `\u200b0x${K}\u200b`, `\ufeff${K}\n`, `0x${K.slice(0, 32)}\n${K.slice(32)}`, `${K.slice(0, 20)} ${K.slice(20, 40)} ${K.slice(40)}`])
      expect(parseKey(t), JSON.stringify(t)).toBe(`0x${K}`);
  });
  it('an address or an encrypted keystore file is named, and never echoed', () => {
    expect(() => parseKey('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266')).toThrow(/This is a wallet address \(40 characters after 0x\), not its private key/);
    const ks = JSON.stringify({ address: 'f39f', crypto: { cipher: 'aes-128-ctr', ciphertext: 'ab'.repeat(32), kdf: 'scrypt' }, version: 3 });
    let m = ''; try { parseKey(ks); } catch (e: any) { m = e.message; }
    expect(m).toMatch(/^This is an encrypted keystore file \(JSON\), not a plain key/); expect(m).not.toContain('ab'.repeat(8));
    expect(() => parseKey('0x' + '12'.repeat(31))).toThrow(/^Paste a private key \(64 hexadecimal characters/);
    expect(() => parseKey('0'.repeat(64))).toThrow('This is not a valid private key.');
  });
});
