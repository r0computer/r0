// NIGHT-2j: several wallet extensions: the user picks one in Account and r0 uses it from then on, over window.ethereum.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetBrowserWallet, browserEth, browserWalletName, browserWallets, pickBrowserWallet, watchBrowserWallet } from '../src/lib/browserWallet.ts';

const g = globalThis as any;
let target: EventTarget;
const store = new Map<string, string>();
const announce = (uuid: string, name: string, provider: any) =>
  target.dispatchEvent(Object.assign(new Event('eip6963:announceProvider'), { detail: { info: { uuid, name, rdns: 'io.' + name.toLowerCase() }, provider } }));
beforeEach(() => {
  target = new EventTarget();
  g.addEventListener = target.addEventListener.bind(target);
  g.dispatchEvent = target.dispatchEvent.bind(target);
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  delete g.ethereum; store.clear();
  _resetBrowserWallet();
  vi.useFakeTimers();
});
afterEach(() => { delete g.addEventListener; delete g.dispatchEvent; delete g.ethereum; delete g.localStorage; vi.useRealTimers(); });

describe('NIGHT-2j picking one of several wallets', () => {
  const mm = { request: async () => [], name: 'mm' }, rabby = { request: async () => [], name: 'rabby' };
  it('without a pick nothing changes: window.ethereum wins', () => {
    g.ethereum = mm; watchBrowserWallet(); announce('a', 'MetaMask', mm); announce('b', 'Rabby', rabby);
    expect(browserEth()).toBe(mm);
    expect(browserWallets().map((w) => w.name)).toEqual(['MetaMask', 'Rabby']);
    expect(browserWallets().some((w) => w.picked)).toBe(false);
  });
  it('a pick wins over window.ethereum, is named, and is kept for the next page', () => {
    g.ethereum = mm; watchBrowserWallet(); announce('a', 'MetaMask', mm); announce('b', 'Rabby', rabby);
    pickBrowserWallet('io.rabby');
    expect(browserEth()).toBe(rabby);
    expect(browserWalletName()).toBe('Rabby');
    expect(browserWallets().find((w) => w.picked)?.id).toBe('io.rabby');
    // next page load: new uuids, same wallets announce again
    const keep = store.get('r0-wallet-pick');
    _resetBrowserWallet(); store.set('r0-wallet-pick', keep!);
    watchBrowserWallet(); announce('c', 'MetaMask', mm); announce('d', 'Rabby', rabby);
    expect(browserEth()).toBe(rabby);
  });
  it('a picked wallet that is gone (extension removed): back to the default', () => {
    store.set('r0-wallet-pick', 'io.rabby');
    g.ethereum = mm; watchBrowserWallet(); announce('a', 'MetaMask', mm);
    expect(browserEth()).toBe(mm);
  });
  it('one wallet announced twice counts once', () => {
    watchBrowserWallet(); announce('a', 'Rabby', rabby); announce('b', 'Rabby', { request: async () => [] });
    expect(browserWallets()).toHaveLength(1);
  });
});
