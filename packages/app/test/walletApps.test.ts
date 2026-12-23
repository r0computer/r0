// W-trade-wallets: only documented links, nothing about the user or order in them, shown only on touch devices
// without a wallet in the page.
import { afterEach, describe, expect, it } from 'vitest';
import { WALLET_APPS, showWalletApps } from '../src/lib/walletApps.ts';

const g = globalThis as any;
afterEach(() => { delete g.ethereum; delete g.matchMedia; });
describe('wallet app links', () => {
  it('are the documented MetaMask link to the bare app host, nothing more', () => {
    expect(WALLET_APPS).toEqual([{ name: 'MetaMask', href: 'https://link.metamask.io/dapp/app.r0.computer' }]);
    for (const w of WALLET_APPS) expect(w.href).not.toMatch(/[?#]/);
  });
  it('show only on a touch device with no wallet in the page', () => {
    g.matchMedia = (q: string) => ({ matches: q === '(pointer: coarse)' });
    expect(showWalletApps()).toBe(true);
    g.ethereum = {};
    expect(showWalletApps()).toBe(false);
    delete g.ethereum;
    g.matchMedia = () => ({ matches: false });
    expect(showWalletApps()).toBe(false);
  });
});
