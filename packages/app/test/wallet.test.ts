// P4: payment wallet helpers (key parsing, balance call, signer) and the Account lock text.
import { shapeParams } from '../src/lib/chainRelay.ts';
import { describe, it, expect, vi } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { verifyTypedData } from 'viem';

const store = new Map<string, unknown>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => store.get(k), put: async (k: string, v: unknown) => void store.set(k, v), del: async (k: string) => void store.delete(k), hasWallet: () => false,
}));
const wallet = await import('../src/lib/wallet.ts');
const { lockText } = await import('../src/ui/Account.tsx');

// Hardhat's first well-known test key (public; never holds real funds).
const K = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const A = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

describe('payment wallet', () => {
  it('parses private keys and refuses everything else with a plain sentence', () => {
    expect(wallet.parseKey(K)).toBe(K);
    expect(wallet.parseKey('  ' + K.slice(2).toUpperCase() + '\n')).toBe(K);
    expect(() => wallet.parseKey('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about')).toThrow(/64 hexadecimal characters/);
    expect(() => wallet.parseKey('0x' + '0'.repeat(64))).toThrow(/not a valid private key/);
    expect(() => wallet.parseKey('0x' + 'f'.repeat(64))).toThrow(/not a valid private key/); // above the curve order
    expect(() => wallet.parseKey(K.slice(0, 60))).toThrow();
  });
  it('creates, imports and forgets; the key stays in the (mocked) vault record', async () => {
    const { wallet: w, phrase } = await wallet.createWallet();
    expect(w.kind).toBe('local');
    expect(phrase.split(' ')).toHaveLength(12);
    expect(JSON.stringify(store.get('pay-wallet'))).not.toContain(phrase.split(' ').slice(0, 3).join(' ')); // phrase never stored
    expect(await wallet.keyFromPhrase(phrase)).toBe((w as any).key);
    expect(w).toMatchObject({ fromPhrase: true });
    expect((w as any).exportedAt).toBeUndefined();
    if (w.kind !== 'local') throw new Error();
    expect(privateKeyToAccount(w.key).address).toBe(w.address);
    expect(await wallet.getWallet()).toEqual(w);
    const i = await wallet.importWallet(K);
    expect(i).toMatchObject({ kind: 'local', address: A, imported: true });
    await wallet.markExported();
    expect((await wallet.getWallet() as any).exportedAt).toBeTruthy();
    await wallet.forgetWallet();
    expect(await wallet.getWallet()).toBeUndefined();
  });
  it('P4c: recovery phrases derive the standard first account; import takes a phrase or a key', async () => {
    // The well-known test phrase (public; never holds real funds) gives the well-known first account.
    const T = 'test test test test test test test test test test test junk';
    expect(await wallet.keyFromPhrase(T)).toBe(K);
    expect(await wallet.keyFromPhrase('  TEST test\ntest test test test test test test test test   junk ')).toBe(K);
    await expect(wallet.keyFromPhrase('test test test test test test test test test test test test')).rejects.toThrow(/do not form a valid phrase/); // checksum (NIGHT-2n wording)
    await expect(wallet.keyFromPhrase('test test test test test test test test test test junk')).rejects.toThrow(/12, 15, 18, 21 or 24/);
    expect(wallet.looksLikePhrase(T)).toBe(true);
    expect(wallet.looksLikePhrase(K)).toBe(false);
    const i = await wallet.importWallet(T);
    expect(i).toMatchObject({ address: A, imported: true, fromPhrase: true, backup: 'phrase' });
    await expect(wallet.importWallet('hello world')).rejects.toThrow(/64 hexadecimal characters/);
    await wallet.forgetWallet();
  });
  it('P4c: backup check positions and answers', async () => {
    const p = wallet.pickCheckPositions(12);
    expect(p).toHaveLength(3);
    expect(new Set(p).size).toBe(3);
    expect(p.every((x) => x >= 1 && x <= 12)).toBe(true);
    expect([...p].sort((a, b) => a - b)).toEqual(p);
    for (let n = 0; n < 200; n++) for (const x of wallet.pickCheckPositions(12)) expect(x >= 1 && x <= 12).toBe(true);
    const ph = 'a b c d e f g h i j k l';
    expect(wallet.checkWords(ph, { 1: 'a', 5: ' E ', 12: 'l' })).toBe(true);
    expect(wallet.checkWords(ph, { 1: 'a', 5: 'f', 12: 'l' })).toBe(false);
    expect(wallet.checkWords(ph, { 13: 'x' })).toBe(false);
    expect(wallet.checkWords(ph, { 0: 'x' })).toBe(false);
    expect(wallet.checkWords(ph, {})).toBe(false);
    // markExported keeps 'phrase' once set; a key export of a never-backed-up wallet records 'key'.
    const { wallet: w } = await wallet.createWallet();
    await wallet.markExported('phrase');
    expect(await wallet.getWallet()).toMatchObject({ address: w.address, backup: 'phrase' });
    await wallet.markExported('key');
    expect((await wallet.getWallet() as any).backup).toBe('phrase');
    await wallet.forgetWallet();
  });
  it('ignores a malformed stored record', async () => {
    store.set('pay-wallet', { kind: 'local', key: 'nope', address: A, createdAt: 'x' });
    expect(await wallet.getWallet()).toBeUndefined();
    store.set('pay-wallet', { kind: 'browser', address: '0x12', connectedAt: 'x' });
    expect(await wallet.getWallet()).toBeUndefined();
    store.delete('pay-wallet');
  });
  it('connecting without a browser wallet says what to do instead', async () => {
    await expect(wallet.connectWallet()).rejects.toThrow(/Create a wallet here instead/);
  });
  it('encodes balanceOf and formats 6-decimal USDC', () => {
    expect(wallet.balanceOfCall(A)).toBe('0x70a08231000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb92266');
    expect(() => wallet.balanceOfCall('0x12')).toThrow();
    expect(wallet.formatUsdc(0n)).toBe('0.00');
    expect(wallet.formatUsdc(1_500_000n)).toBe('1.50');
    expect(wallet.formatUsdc(20_000_000n)).toBe('20.00');
    expect(wallet.formatUsdc(123_456n)).toBe('0.12');
  });
  it('reads the balance through the relay reader (W3) and refuses odd answers', async () => {
    let sent: any;
    const ok = async (method: string, params?: unknown[]) => { sent = { method, params }; return '0x' + (2_500_000).toString(16).padStart(64, '0'); };
    expect(await wallet.usdcBalance(A, ok)).toBe('2.50');
    expect(sent).toEqual({ method: 'eth_call', params: [{ to: wallet.USDC_BASE_SEPOLIA, data: wallet.balanceOfCall(A) }, 'latest'] });
    await expect(wallet.usdcBalance(A, async () => { throw new Error('x'); })).rejects.toThrow(/Could not read the balance/);
    await expect(wallet.usdcBalance(A, async () => ({ odd: 1 }))).rejects.toThrow(/Could not read the balance/);
  });
  it('W3: viem reads are shaped to what the gateway allows', () => {
    expect(shapeParams('eth_call', [{ to: A, data: '0x12', from: A, gas: '0x1' }])).toEqual([{ to: A, data: '0x12' }, 'latest']);
    expect(shapeParams('eth_call', [{ to: A, input: '0x34' }, '0x10'])).toEqual([{ to: A, data: '0x34' }, '0x10']);
    expect(shapeParams('eth_getCode', [A, 'latest'])).toEqual([A, 'latest']);
  });
  it('a local wallet signs the EIP-3009 authorization x402 asks for, verifiably', async () => {
    const s = await wallet.x402Signer({ kind: 'local', key: K, address: A, createdAt: '' });
    expect(s.address).toBe(A);
    const td = {
      domain: { name: 'USDC', version: '2', chainId: 84532, verifyingContract: wallet.USDC_BASE_SEPOLIA as `0x${string}` },
      types: { TransferWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] },
      primaryType: 'TransferWithAuthorization' as const,
      message: { from: A as `0x${string}`, to: '0x000000000000000000000000000000000000dEaD' as `0x${string}`, value: 1_000_000n, validAfter: 0n, validBefore: 9_999_999_999n, nonce: ('0x' + '11'.repeat(32)) as `0x${string}` },
    };
    const sig = await s.signTypedData(td);
    expect(await verifyTypedData({ ...td, address: A as `0x${string}`, signature: sig })).toBe(true);
  });
});

describe('Account lock text', () => {
  it('says plainly how the history is locked', () => {
    expect(lockText({ method: 'passkey' }).title).toBe('Locked with a passkey');
    expect(lockText({ method: 'wallet', address: A }).detail).toContain('0xf39F…2266');
    expect(lockText({ method: 'device' }).detail).toMatch(/A passkey is stronger/);
    expect(lockText(undefined).title).toBe('No vault on this device');
  });
});

describe('P4d: passkey smart account record', () => {
  it('accepts a well-formed smart record and refuses broken ones', async () => {
    const ok = { kind: 'smart', address: A, credentialId: 'abc', publicKey: '0x' + '11'.repeat(64), createdAt: '2026-12-20T00:00:00Z' };
    expect(wallet.validWallet(ok)).toBe(true);
    expect(wallet.validWallet({ ...ok, credentialId: '' })).toBe(false);
    expect(wallet.validWallet({ ...ok, publicKey: '0x12' })).toBe(false);
    // P4e: paying from it works through the gateway (tests/chain/p4e-fork.mjs); a gateway without it says so plainly
    expect(wallet.SMART_PAY_OFF).not.toMatch(/soon/);
  });
});
