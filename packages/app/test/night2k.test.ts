// NIGHT-2k: Account follows an account switch inside the wallet: currentAccount reads it without a prompt,
// onAccountChange follows 'accountsChanged' and stops cleanly.
import { describe, expect, it } from 'vitest';
import { currentAccount, onAccountChange } from '../src/lib/browserWallet.ts';

const A = '0x1111111111111111111111111111111111111111', B = '0x2222222222222222222222222222222222222222';

describe('NIGHT-2k wallet account switch', () => {
  it('reads the current account with eth_accounts only, and nothing on errors or odd answers', async () => {
    const asked: string[] = [];
    expect(await currentAccount({ request: async ({ method }: any) => { asked.push(method); return [A]; } })).toBe(A);
    expect(asked).toEqual(['eth_accounts']);
    expect(await currentAccount({ request: async () => [] })).toBeUndefined();
    expect(await currentAccount({ request: async () => ['not an address'] })).toBeUndefined();
    expect(await currentAccount({ request: async () => { throw Object.assign(new Error('locked'), { code: 4100 }); } })).toBeUndefined();
    expect(await currentAccount(undefined)).toBeUndefined();
  });

  it('follows accountsChanged and removes its listener', () => {
    const hs = new Set<(a: unknown) => void>();
    const eth = { on: (e: string, h: any) => { if (e === 'accountsChanged') hs.add(h); }, removeListener: (e: string, h: any) => { if (e === 'accountsChanged') hs.delete(h); } };
    const seen: (string | undefined)[] = [];
    const off = onAccountChange(eth, (a) => seen.push(a));
    for (const h of hs) { h([B]); h([]); h('junk'); }
    expect(seen).toEqual([B, undefined, undefined]);
    off();
    expect(hs.size).toBe(0);
  });

  it('works with wallets that only have off(), and with none of on/off', () => {
    const hs = new Set<any>();
    const off = onAccountChange({ on: (_e: string, h: any) => hs.add(h), off: (_e: string, h: any) => hs.delete(h) }, () => {});
    expect(hs.size).toBe(1); off(); expect(hs.size).toBe(0);
    expect(() => onAccountChange({ request: async () => [] }, () => {})()).not.toThrow();
    expect(() => onAccountChange({ on: () => { throw new Error('no'); } }, () => {})()).not.toThrow();
  });
});
