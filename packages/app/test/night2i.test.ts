// NIGHT-2i: buying test credits with a browser wallet on another network. The wallet is put on Base Sepolia first (added
// if it does not know it); a refusal is one plain sentence and the wallet is never asked to sign on another network.
import { describe, it, expect, vi, afterEach } from 'vitest';
vi.mock('../src/lib/vault.ts', () => ({ get: async () => undefined, put: async () => {}, del: async () => {} }));
const { x402Signer } = await import('../src/lib/wallet.ts');
const browser = { kind: 'browser', address: ('0x' + 'a'.repeat(40)) as `0x${string}`, connectedAt: '2026-12-26T00:00:00Z' } as const;
afterEach(() => { delete (globalThis as any).ethereum; });
function wallet(opts: { chain: string; known?: boolean; refuse?: 'switch' | 'add' }) {
  const asked: string[] = []; let chain = opts.chain; let known = opts.known ?? true;
  (globalThis as any).ethereum = { request: async ({ method, params }: any) => {
    asked.push(method);
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [browser.address];
    if (method === 'eth_chainId') return chain;
    if (method === 'wallet_switchEthereumChain') {
      if (opts.refuse === 'switch') throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      if (!known) throw Object.assign(new Error('Unrecognized chain ID "0x14a34".'), { code: 4902 });
      chain = params[0].chainId; return null;
    }
    if (method === 'wallet_addEthereumChain') {
      if (opts.refuse === 'add') throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      expect(params[0].chainId).toBe('0x14a34'); expect(params[0].rpcUrls).toEqual(['https://sepolia.base.org']);
      known = true; chain = params[0].chainId; return null;
    }
    throw new Error('unexpected ' + method);
  } };
  return { asked, chain: () => chain };
}
describe('NIGHT-2i test credits from a browser wallet on another network', () => {
  it('on Ethereum: switched to Base Sepolia before anything is signed', async () => {
    const w = wallet({ chain: '0x1' });
    const s = await x402Signer(browser);
    expect(w.chain()).toBe('0x14a34');
    expect(s.address.toLowerCase()).toBe(browser.address);
  });
  it('a wallet that does not know Base Sepolia is asked to add it', async () => {
    const w = wallet({ chain: '0x1', known: false });
    await x402Signer(browser);
    expect(w.asked).toContain('wallet_addEthereumChain');
    expect(w.chain()).toBe('0x14a34');
  });
  it('refusing the switch: one plain sentence, never a signature request', async () => {
    const w = wallet({ chain: '0x1', refuse: 'switch' });
    await expect(x402Signer(browser)).rejects.toThrow(/stayed on Ethereum.*Nothing was sent/);
    expect(w.asked.some((m) => m.startsWith('eth_sign'))).toBe(false);
  });
  it('already on Base Sepolia: no switch asked', async () => {
    const w = wallet({ chain: '0x14a34' });
    await x402Signer(browser);
    expect(w.asked).not.toContain('wallet_switchEthereumChain');
  });
});
