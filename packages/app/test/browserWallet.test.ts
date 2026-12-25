// NIGHT-2d: the wallet is found when it arrives late or only announces itself through EIP-6963.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetBrowserWallet, browserEth, browserWalletName, watchBrowserWallet } from '../src/lib/browserWallet.ts';

const g = globalThis as any;
let target: EventTarget;
const announce = (uuid: string, name: string, provider: any) =>
  target.dispatchEvent(Object.assign(new Event('eip6963:announceProvider'), { detail: { info: { uuid, name, rdns: 'x.' + name }, provider } }));

beforeEach(() => {
  target = new EventTarget();
  g.addEventListener = target.addEventListener.bind(target);
  g.dispatchEvent = target.dispatchEvent.bind(target);
  delete g.ethereum;
  _resetBrowserWallet();
  vi.useFakeTimers();
});
afterEach(() => { delete g.addEventListener; delete g.dispatchEvent; delete g.ethereum; vi.useRealTimers(); });

describe('browserEth', () => {
  it('uses window.ethereum when it is there', () => {
    const eth = { request: async () => [] };
    g.ethereum = eth;
    expect(browserEth()).toBe(eth);
    expect(browserWalletName()).toBeUndefined();
  });

  it('finds a wallet that only announces through EIP-6963, answering r0\'s request', () => {
    const p = { request: async () => [] };
    target.addEventListener('eip6963:requestProvider', () => announce('u1', 'Rabby', p));
    expect(browserEth()).toBe(p);
    expect(browserWalletName()).toBe('Rabby');
  });

  it('keeps the first announced wallet, ignores repeats and things without request()', () => {
    watchBrowserWallet();
    announce('bad', 'Bad', {});
    const a = { request: async () => [] }, b = { request: async () => [] };
    announce('a', 'First', a); announce('a', 'First again', a); announce('b', 'Second', b);
    expect(browserEth()).toBe(a);
    expect(browserWalletName()).toBe('First');
  });

  it('tells screens when window.ethereum turns up late (event or a later look)', async () => {
    const { useBrowserEth } = await import('../src/lib/browserWallet.ts');
    expect(typeof useBrowserEth).toBe('function');
    watchBrowserWallet();
    expect(browserEth()).toBeUndefined();
    g.ethereum = { request: async () => [] };
    target.dispatchEvent(new Event('ethereum#initialized'));
    expect(browserEth()).toBe(g.ethereum);
  });

  it('does nothing outside a browser (no addEventListener)', () => {
    delete g.addEventListener;
    expect(browserEth()).toBeUndefined();
  });
});
