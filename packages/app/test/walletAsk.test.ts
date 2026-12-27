// FIX-wallet4100: the shared wallet helper with a fake EIP-1193 wallet: 4100 once then ok, 4100 twice, 4001, no
// accounts, account changed in between, nested codes, and transactions never retried by themselves.
import { describe, it, expect } from 'vitest';
import { walletAccount, walletPersonalSign, walletCode, plainWalletError, afterTxError, txHashOf } from '../src/lib/walletAsk.ts';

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

// NIGHT-2: a wallet that never answers, refuses or does not know the network, or changes account/network mid-flow.
import { ensureChain, stillSame, noAnswer, netName, walletWaitMs, NO_ANSWER, stillWaiting } from '../src/lib/walletAsk.ts';
describe('NIGHT-2 wallet faults', () => {
  const never = () => new Promise(() => {});
  const withWait = async (ms: number, f: () => Promise<void>) => { (globalThis as any).__r0WalletWaitMs = ms; try { await f(); } finally { delete (globalThis as any).__r0WalletWaitMs; } };
  it('default wait is a minute; a silent wallet gives the button back with a plain sentence', async () => {
    expect(walletWaitMs()).toBe(60_000);
    await withWait(30, async () => {
      const w = { request: never };
      const e: any = await walletAccount(w).catch((x) => x);
      expect(e.code).toBe(NO_ANSWER);
      expect(e.message).toMatch(/has not answered for 0 seconds.*Open the wallet app.*Nothing was signed or sent/);
    });
    expect(noAnswer(60_000).message).toMatch(/for 60 seconds/);
  });
  it('a signature waits twice as long as an account request', async () => {
    await withWait(40, async () => {
      let n = 0;
      const w = { request: ({ method }: any) => method === 'eth_requestAccounts' ? Promise.resolve([A]) : new Promise((ok) => setTimeout(() => ok('0x' + (++n)), 60)) };
      expect((await walletPersonalSign(w, 'hi')).sig).toBe('0x1');
    });
  });
  it('already on the network: no switch asked', async () => {
    const w = fake({ eth_chainId: ['0x14a34'] });
    expect(await ensureChain(w, 84532)).toBe(84532);
    expect(w.calls).toEqual(['eth_chainId']);
  });
  it('switch refused: says where the wallet stayed and that nothing was sent', async () => {
    const w = fake({ eth_chainId: ['0x2105'], wallet_switchEthereumChain: [err(4001)] });
    const e: any = await ensureChain(w, 84532).catch((x) => x);
    expect(e.message).toBe('The wallet stayed on Base. Nothing was sent. Tap again and accept the switch to Base Sepolia (test network), or switch in the wallet first.');
  });
  it('unknown network (4902): asks to add it, then switches', async () => {
    let chain = '0x1';
    const calls: any[] = [];
    const w = { request: async ({ method, params }: any) => {
      calls.push({ method, params });
      if (method === 'eth_chainId') return chain;
      if (method === 'wallet_switchEthereumChain') { if (!calls.some((c) => c.method === 'wallet_addEthereumChain')) throw err(4902, 'Unrecognized chain'); chain = params[0].chainId; return null; }
      if (method === 'wallet_addEthereumChain') return null;
      throw err(4200);
    } };
    expect(await ensureChain(w, 84532)).toBe(84532);
    const add = calls.find((c) => c.method === 'wallet_addEthereumChain').params[0];
    expect(add).toMatchObject({ chainId: '0x14a34', chainName: 'Base Sepolia', rpcUrls: ['https://sepolia.base.org'], nativeCurrency: { symbol: 'ETH', decimals: 18 } });
  });
  it('MetaMask-style -32603 "Unrecognized chain ID" also counts as unknown', async () => {
    let chain = '0x1';
    const w = { request: async ({ method, params }: any) => {
      if (method === 'eth_chainId') return chain;
      if (method === 'wallet_switchEthereumChain') { if (chain === '0x1') throw err(-32603, 'Unrecognized chain ID "0x14a34". Try adding the chain using wallet_addEthereumChain first.'); return null; }
      if (method === 'wallet_addEthereumChain') { chain = params[0].chainId; return null; } // this wallet switches on add
      throw err(4200);
    } };
    expect(await ensureChain(w, 84532)).toBe(84532);
  });
  it('add refused: plain sentence, nothing sent', async () => {
    const w = fake({ eth_chainId: ['0x1'], wallet_switchEthereumChain: [err(4902)], wallet_addEthereumChain: [err(4001)] });
    expect((await ensureChain(w, 84532).catch((x) => x)).message).toMatch(/^The wallet stayed on Ethereum\. Nothing was sent\./);
  });
  it('wallet says yes but stays on another network', async () => {
    const w = fake({ eth_chainId: ['0x89'], wallet_switchEthereumChain: [null] });
    expect((await ensureChain(w, 8453).catch((x) => x)).message).toBe('Your wallet is still on Polygon, not Base. Nothing was sent. Switch to Base in the wallet, then tap again.');
  });
  it('switch never answered: the wait ends with a plain sentence', async () => {
    await withWait(30, async () => {
      const w = { request: ({ method }: any) => method === 'eth_chainId' ? Promise.resolve('0x1') : never() };
      expect(((await ensureChain(w, 84532).catch((x) => x)) as any).code).toBe(NO_ANSWER);
    });
  });
  it('stillSame: account or network changed between steps', async () => {
    await expect(stillSame(fake({ eth_accounts: [[A]], eth_chainId: ['0x14a34'] }), A, 84532, 'Nothing was sent.')).resolves.toBeUndefined();
    expect((await stillSame(fake({ eth_accounts: [[B]], eth_chainId: ['0x14a34'] }), A, 84532, 'Step 1 was sent.').catch((x) => x)).message)
      .toBe('The wallet switched to account 0x7099…79c8 during this. Step 1 was sent. Switch back to 0xf39f…2266 in the wallet, then tap again.');
    expect((await stillSame(fake({ eth_accounts: [[A]], eth_chainId: ['0x2105'] }), A, 84532, 'Nothing was sent.').catch((x) => x)).message)
      .toBe('The wallet moved to Base during this. Nothing was sent. Switch back to Base Sepolia (test network) in the wallet, then tap again.');
  });
  it('netName and stillWaiting', async () => {
    expect(netName(8453)).toBe('Base'); expect(netName(999)).toBe('network 999'); expect(netName(NaN)).toBe('an unknown network');
    let hit = 0; stillWaiting(() => hit++, 5); const stop = stillWaiting(() => hit += 10, 5); stop();
    await new Promise((ok) => setTimeout(ok, 20)); expect(hit).toBe(1);
  });
});

describe('txHashOf (NIGHT-2aa)', () => {
  const H = '0x' + 'ab'.repeat(32);
  it('keeps a real hash, lowercased and trimmed', () => {
    expect(txHashOf(H)).toBe(H);
    expect(txHashOf(H.toUpperCase().replace('0X', '0x'))).toBe(H);
    expect(txHashOf(' ' + H + '\n')).toBe(H);
  });
  it('refuses what closed wallets answer', () => {
    for (const v of [null, undefined, '', '0x', '0x0', 'null', H.slice(0, 65), H + '0', { hash: H }, 1, true]) expect(txHashOf(v)).toBeUndefined();
  });
});
