// MAIN2-c (switched off): buying credits with real USDC on Base. Browser wallets only, which balance a message spends,
// and a failed message gives its credits back to the pocket that paid.
import { describe, it, expect, vi, afterEach } from 'vitest';
const store = new Map<string, string>();
vi.mock('../src/lib/vault.ts', () => ({
  get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) : undefined),
  put: async (k: string, v: unknown) => { store.set(k, JSON.stringify(v)); },
  del: async (k: string) => { store.delete(k); },
}));
// Requests to the gateway: recorded, answered with a refusal (the image and audio tests below).
const sent: { path: string; headers: [string, string][] }[] = [];
vi.mock('../../attest/src/client.ts', async (orig) => ({ ...(await orig<any>()),
  ohttpFetch: async (_o: unknown, _m: string, path: string, headers: [string, string][]) => {
    sent.push({ path, headers });
    return { status: 503, headers: [], body: new Response(JSON.stringify({ error: 'upstream down' })).body };
  },
}));
const credits = await import('../src/lib/credits.ts');
const { mainnetPayRefusal, x402Signer } = await import('../src/lib/wallet.ts');
import type { Config } from '../src/lib/api';
import { ed25519 } from '@noble/curves/ed25519.js';
import type { ImageModel } from '../src/lib/imagegen.ts';

const packs = [{ id: 'p100', credits: 100, price: '$0.10', usd: 0.1 }];
const off = { models: [], issuerKey: 'VERIFIED-KEY', packs } as unknown as Config;
const on = { ...off, main2: { key: 'MAIN-KEY', network: 'eip155:8453', payTo: '0x' + '1'.repeat(40), packs, buy: '/credits/base/buy', limits: { purchaseUsdMax: 10, walletUsdPerDay: 10, totalUsdPerDay: 100 } } } as unknown as Config;
const local = { kind: 'local', key: ('0x' + '2'.repeat(64)) as `0x${string}`, address: ('0x' + '3'.repeat(40)) as `0x${string}`, createdAt: '2026-12-25T00:00:00Z' } as const;
const browser = { kind: 'browser', address: ('0x' + 'a'.repeat(40)) as `0x${string}`, connectedAt: '2026-12-25T00:00:00Z' } as const;

afterEach(() => { store.clear(); sent.length = 0; delete (globalThis as any).ethereum; });

describe('MAIN2-c: which balance a message spends', () => {
  it('free and test credits first; mainnet credits only when those do not cover the message', () => {
    expect(credits.pickPurse(5, 50, 3, true)).toBe('verified');
    expect(credits.pickPurse(2, 50, 3, true)).toBe('base');
    expect(credits.pickPurse(2, 2, 3, true)).toBe('verified'); // neither covers it: the Verified pocket says so
    expect(credits.pickPurse(0, 50, 3, false)).toBe('verified'); // purchases closed: mainnet credits are not used
  });

  it('a message is paid from one pocket only, and a refund goes back to that pocket', async () => {
    await credits.importTokens(on, ['v1']);
    await credits.mainnet.importTokens(on, ['m1', 'm2', 'm3']);
    expect(await credits.spendable(on)).toBe(4);
    expect(await credits.spendable(off)).toBe(1); // without main2 the mainnet pocket is not counted
    const p = await credits.purseFor(on, 2);
    expect(p).toBe(credits.mainnet);
    const t = await p.take(on, 2, 'm/x');
    expect(t).toEqual(['m1', 'm2']);
    expect(await credits.balance(on)).toBe(1);
    expect(await p.afterFailure(on, t, { status: 502, notSent: true }, 'm/x')).toBe('back');
    expect(await credits.mainnet.balance(on)).toBe(3);
    expect(await credits.balance(on)).toBe(1);
    expect(await credits.purseFor(on, 1)).toBe(credits.verified);
    expect(await credits.purseFor(off, 2)).toBe(credits.verified);
    const u = await credits.usage();
    expect(u.filter((e) => e.net === 'base').map((e) => e.kind)).toEqual(['spend', 'refund']);
  });
});

describe('MAIN2-c: paying with real USDC', () => {
  it('only from a browser wallet app, never from a key kept in this browser', () => {
    expect(mainnetPayRefusal(undefined)).toBeUndefined();
    expect(mainnetPayRefusal(browser)).toBeUndefined();
    expect(mainnetPayRefusal(local)).toMatch(/wallet app you control.*Nothing was paid/);
    expect(mainnetPayRefusal({ kind: 'smart', address: browser.address, credentialId: 'c', publicKey: '0x00', createdAt: '' })).toMatch(/passkey accounts are for test money only/);
    expect(mainnetPayRefusal({ ...browser, via: 'base' })).toMatch(/Nothing was paid/);
  });

  it('not on sale without main2; a local wallet is refused before anything is asked of r0', async () => {
    await expect(credits.mainnet.buy(off, 'p100')).rejects.toThrow(/not on sale/);
    store.set('pay-wallet', JSON.stringify(local));
    const fetched = vi.spyOn(globalThis, 'fetch');
    await expect(credits.mainnet.buy(on, 'p100')).rejects.toThrow(/wallet app you control/);
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
    await expect(credits.mainnet.buy(on, 'p999')).rejects.toThrow(/Unknown pack/);
  });

  it('the mainnet signer puts the wallet on Base first and refuses another account', async () => {
    let chain = '0x14a34'; const asked: string[] = [];
    (globalThis as any).ethereum = { request: async ({ method, params }: any) => {
      asked.push(method);
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [browser.address];
      if (method === 'eth_chainId') return chain;
      if (method === 'wallet_switchEthereumChain') { chain = params[0].chainId; return null; }
      throw new Error('unexpected ' + method);
    } };
    const s = await x402Signer(browser, 'main');
    expect(s.address.toLowerCase()).toBe(browser.address);
    expect(chain).toBe('0x2105');
    expect(asked).toContain('wallet_switchEthereumChain');
    await expect(x402Signer({ ...browser, address: ('0x' + 'b'.repeat(40)) as `0x${string}` }, 'main')).rejects.toThrow(/Switch your browser wallet/);
    await expect(x402Signer(local, 'main')).rejects.toThrow(/wallet app you control/);
  });

  it('a wallet that refuses the switch to Base is not asked to sign', async () => {
    const asked: string[] = [];
    (globalThis as any).ethereum = { request: async ({ method }: any) => {
      asked.push(method);
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [browser.address];
      if (method === 'eth_chainId') return '0x14a34';
      if (method === 'wallet_switchEthereumChain') throw Object.assign(new Error('User rejected'), { code: 4001 });
      throw new Error('unexpected ' + method);
    } };
    await expect(x402Signer(browser, 'main')).rejects.toThrow(/stayed on Base Sepolia.*Nothing was sent/);
    expect(asked.some((m) => m.startsWith('eth_sign'))).toBe(false);
  });
});

describe('MAIN2-c: images, speech and transcription pay like a message', () => {
  const key = Buffer.from(ed25519.getPublicKey(ed25519.utils.randomSecretKey())).toString('hex'); // a real point: the request is really sealed
  const check = async () => ({ ok: true, state: 'verified', identity: { e2eeKey: key, e2eeKem: 'x25519', host: 'h.example' } }) as any;
  const creditsSent = () => sent[0].headers.find(([k]) => k === 'x-r0-credits')?.[1];

  it('an image is paid from mainnet credits only when free and test credits do not cover it, and refunded there', async () => {
    const { generateImage } = await import('../src/lib/imagegen.ts');
    await credits.importTokens(on, ['v1']);
    await credits.mainnet.importTokens(on, ['m1', 'm2', 'm3']);
    const img = { id: 'i/x', name: 'x', provider: 'near', credits: 2, task: 'image', e2ee: 'near-v4', sizes: ['512x512'] } as ImageModel;
    await expect(generateImage(on, img, 'a cat', { check })).rejects.toThrow(/Image generation failed: upstream down/);
    expect(sent[0].path).toBe('/v1/image');
    expect(creditsSent()).toBe('m1,m2'); // one kind of credit per request: the gateway refuses mixed ones
    expect(await credits.mainnet.balance(on)).toBe(3); // refused by the gateway: back to the pocket that paid
    expect(await credits.balance(on)).toBe(1);
    sent.length = 0;
    await expect(generateImage(off, img, 'a cat', { check })).rejects.toThrow(/enough credits|out of credits/); // purchases closed: mainnet credits unused
    expect(sent).toEqual([]);
  });

  it('speech and transcription use free and test credits first', async () => {
    const { synthesize } = await import('../src/lib/speak.ts');
    const { transcribe } = await import('../src/lib/transcribe.ts');
    await credits.importTokens(on, ['v1']);
    await credits.mainnet.importTokens(on, ['m1']);
    const tts = { id: 'a/tts', name: 't', provider: 'near', credits: 1, task: 'speak', voices: ['v'], maxChars: 600 } as any;
    await expect(synthesize(on, tts, 'hello', { check })).rejects.toThrow(/Reading aloud failed/);
    expect(creditsSent()).toBe('v1');
    sent.length = 0;
    await credits.take(on, 1, 'x'); // free credits used up
    const stt = { id: 'a/stt', name: 's', provider: 'near', credits: 1, task: 'transcribe', maxBytes: 1e6 } as any;
    await expect(transcribe(on, stt, { name: 'a.wav', type: 'audio/wav', bytes: new Uint8Array(10) }, { check })).rejects.toThrow(/Transcription failed/);
    expect(creditsSent()).toBe('m1');
    expect(await credits.mainnet.balance(on)).toBe(1);
    expect((await credits.usage()).filter((e) => e.net === 'base').map((e) => e.kind)).toEqual(['spend', 'refund']);
  });
});
