// FIX-wallet4100: the shared wallet helper with a fake EIP-1193 wallet: 4100 once then ok, 4100 twice, 4001, no
// accounts, account changed in between, nested codes, and transactions never retried by themselves.
import { describe, it, expect } from 'vitest';
import { walletAccount, walletPersonalSign, walletCode, plainWalletError, afterTxError } from '../src/lib/walletAsk.ts';

const A = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266', B = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';
const err = (code: number, message = 'raw wallet text') => Object.assign(new Error(message), { code });
const RAW = 'The requested method and/or account has not been authorized by the user.';

/** A fake wallet: `script` gives per method a list of answers (an Error is thrown); the last one repeats. */
function fake(script: Record<string, unknown[]>) {
  const calls: string[] = [];
  const n: Record<string, number> = {};
  return { calls, request: async ({ method }: { method: string }) => {
    calls.push(method);
    const list = script[method];
    if (!list) throw err(4200, 'unsupported');
    const i = Math.min(n[method] = (n[method] ?? -1) + 1, list.length - 1);
    const v = list[i];
    if (v instanceof Error) throw v;
    return v;
  } };
}

describe('walletPersonalSign', () => {
  it('signs at once when the wallet allows it', async () => {
    const w = fake({ eth_requestAccounts: [[A]], personal_sign: ['0xabc1'] });
    expect(await walletPersonalSign(w, 'hi')).toEqual({ address: A, sig: '0xabc1' });
    expect(w.calls).toEqual(['eth_requestAccounts', 'personal_sign']);
  });
  it('4100 once: asks for the permission once, reads the account again, retries once', async () => {
    const w = fake({ eth_requestAccounts: [[A]], personal_sign: [err(4100, RAW), '0xabc2'], wallet_requestPermissions: [[{}]], eth_accounts: [[A]] });
    expect(await walletPersonalSign(w, 'hi')).toEqual({ address: A, sig: '0xabc2' });
    expect(w.calls).toEqual(['eth_requestAccounts', 'personal_sign', 'wallet_requestPermissions', 'eth_accounts', 'personal_sign']);
  });
  it('4100 nested in data.originalError counts as 4100', async () => {
    const nested = Object.assign(new Error('Internal JSON-RPC error.'), { code: -32603, data: { originalError: { code: 4100, message: RAW } } });
    expect(walletCode({ data: { originalError: { code: 4100 } } })).toBe(4100);
    const inner = Object.assign(new Error('Internal JSON-RPC error.'), { data: { originalError: { code: 4100, message: RAW } } });
    const w = fake({ eth_requestAccounts: [[A]], personal_sign: [inner, '0xabc3'], wallet_requestPermissions: [[{}]], eth_accounts: [[A]] });
    expect((await walletPersonalSign(w, 'hi')).sig).toBe('0xabc3');
    expect(walletCode(nested)).toBe(-32603); // the outer code wins when it is a number, as wallets send it
  });
  it('4100 twice: stops after one retry with a plain sentence, never the raw wallet text', async () => {
    const w = fake({ eth_requestAccounts: [[A]], personal_sign: [err(4100, RAW)], wallet_requestPermissions: [[{}]], eth_accounts: [[A]] });
    const e = await walletPersonalSign(w, 'hi').catch((x) => x);
    expect(e.message).toMatch(/did not allow this site to use your account/);
    expect(e.message).not.toContain(RAW);
    expect(w.calls.filter((c) => c === 'personal_sign')).toHaveLength(2);
    expect(w.calls.filter((c) => c === 'wallet_requestPermissions')).toHaveLength(1);
  });
  it('4001 is a refusal: "You declined in the wallet", no second prompt', async () => {
    const w = fake({ eth_requestAccounts: [[A]], personal_sign: [err(4001, 'User rejected the request.')] });
    const e = await walletPersonalSign(w, 'hi').catch((x) => x);
    expect(e.message).toMatch(/^You declined in the wallet\./);
    expect(w.calls).toEqual(['eth_requestAccounts', 'personal_sign']);
  });
  it('declining the permission prompt is a refusal too', async () => {
    const w = fake({ eth_requestAccounts: [[A]], personal_sign: [err(4100, RAW)], wallet_requestPermissions: [err(4001)] });
    expect((await walletPersonalSign(w, 'hi').catch((x) => x)).message).toMatch(/^You declined in the wallet\./);
  });
  it('no accounts: one plain sentence', async () => {
    const w = fake({ eth_requestAccounts: [[]] });
    expect((await walletPersonalSign(w, 'hi').catch((x) => x)).message).toMatch(/gave no account/);
    const w2 = fake({ eth_requestAccounts: [err(4100, RAW), []], wallet_requestPermissions: [[{}]], eth_accounts: [[]] });
    expect((await walletAccount(w2).catch((x) => x)).message).toMatch(/gave no account/);
  });
  it('account changed in between: the new account signs, unless a given account must sign', async () => {
    const w = fake({ eth_requestAccounts: [[A]], personal_sign: [err(4100, RAW), '0xabc4'], wallet_requestPermissions: [[{}]], eth_accounts: [[B]] });
    expect(await walletPersonalSign(w, 'hi')).toEqual({ address: B, sig: '0xabc4' });
    const w2 = fake({ eth_requestAccounts: [[A]], personal_sign: [err(4100, RAW), '0xabc5'], wallet_requestPermissions: [[{}]], eth_accounts: [[B]] });
    const e = await walletPersonalSign(w2, 'hi', { want: A }).catch((x) => x);
    expect(e.message).toMatch(/Switch accounts/);
    expect(w2.calls.filter((c) => c === 'personal_sign')).toHaveLength(1); // B never signs
  });
  it('a wallet without wallet_requestPermissions falls back to eth_requestAccounts', async () => {
    const w = fake({ eth_requestAccounts: [[A]], personal_sign: [err(4100, RAW), '0xabc6'], eth_accounts: [[]] });
    expect((await walletPersonalSign(w, 'hi')).sig).toBe('0xabc6');
  });
  it('a raw wallet error without a code is not shown', async () => {
    const w = fake({ eth_requestAccounts: [[A]], personal_sign: [new Error(RAW)] });
    const e = await walletPersonalSign(w, 'hi').catch((x) => x);
    expect(e.message).not.toContain(RAW);
    expect(e.message).toMatch(/could not sign/);
  });
});

describe('walletAccount', () => {
  it('4100 on eth_requestAccounts: one permission prompt, then the account', async () => {
    const w = fake({ eth_requestAccounts: [err(4100, RAW)], wallet_requestPermissions: [[{}]], eth_accounts: [[A]] });
    expect(await walletAccount(w)).toBe(A);
  });
  it('a request already waiting in the wallet gets its own sentence', async () => {
    const w = fake({ eth_requestAccounts: [err(-32002, 'Already processing')] });
    expect((await walletAccount(w).catch((x) => x)).message).toMatch(/already has a request waiting/);
  });
});

describe('transactions', () => {
  it('on 4100 the permission is asked again but the transaction is not sent again', async () => {
    const w = fake({ wallet_requestPermissions: [[{}]], eth_accounts: [[A]], eth_sendTransaction: ['0xhash'] });
    const e = await afterTxError(w, err(4100, RAW));
    expect(e.message).toMatch(/Nothing was sent\. Tap again/);
    expect(w.calls).not.toContain('eth_sendTransaction');
  });
  it('wrong network and refusals are plain', async () => {
    expect(plainWalletError(err(4902)).message).toMatch(/does not know this network/);
    expect((await afterTxError(fake({}), err(4001))).message).toMatch(/^You declined/);
    expect(plainWalletError(new Error('The price moved since this card was shown.')).message).toMatch(/price moved/); // r0's own text stays
  });
});
