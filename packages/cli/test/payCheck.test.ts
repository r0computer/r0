// Found by the review of 2026-12-21.
import { beforeAll, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { x402Credits, TokenPool } from '../src/agent.ts';
import { API, key, paidGateway } from './paidGateway.ts';
import { checkPaymentRequest, PACK_PRICES, PAY_ASSET, PAY_NETWORK, R0_PAY_TO } from '../../attest/src/payCheck.ts';
import { PACKS } from '../../gateway/src/x402.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';

vi.setConfig({ testTimeout: 20_000 }); // a pack is 100 blind signatures
let f: typeof fetch, fac: any, payHeaders: string[], hooks: { ask?: (pr: any) => void };
beforeAll(async () => { ({ f, fac, payHeaders, hooks } = await paidGateway()); });

describe('what a wallet is asked to sign', () => {
  const source = (pool: TokenPool, g = f) => x402Credits({ api: API, fetchImpl: g, privateKey: key, pool });
  it('a changed payment request is not signed, and a credit key that is not in the key log buys nothing', async () => {
    const paid = payHeaders.length;
    for (const c of [(p: any) => { p.accepts[0].amount = '1000000'; }, (p: any) => { p.accepts[0].asset = '0x' + '77'.repeat(20); }, (p: any) => { p.accepts[0].maxTimeoutSeconds = 315360000; }, (p: any) => { p.accepts[0].network = 'eip155:8453'; }, (p: any) => { p.accepts.push(p.accepts[0]); }])
    {
      let asked = 0; hooks.ask = (pr) => { asked++; c(pr); };
      await expect(source(new TokenPool()).take(1)).rejects.toThrow(/nothing was signed/);
      expect(asked).toBe(1);
    }
    hooks.ask = undefined;
    const other = await CreditIssuer.create();
    const swapped = (async (u: any, i?: any) => { const r = await f(u, i); return String(u).endsWith('/config') ? Response.json({ ...(await r.json() as any), issuerKey: other.publicKeyB64 }) : r; }) as typeof fetch;
    await expect(source(new TokenPool(), swapped).take(1)).rejects.toThrow(/nothing was paid/);
    expect(payHeaders).toHaveLength(paid);
  });
  it("only r0's own address is paid on r0's own host, and the built-in prices are the server's", () => {
    const pr = (payTo: string) => ({ accepts: [{ scheme: 'exact', network: PAY_NETWORK, asset: PAY_ASSET, amount: '100000', maxTimeoutSeconds: 300, payTo }] });
    expect(() => checkPaymentRequest(pr(R0_PAY_TO), 'p100', 'app.r0.computer')).not.toThrow();
    expect(() => checkPaymentRequest(pr('0x' + '66'.repeat(20)), 'p100', 'app.r0.computer')).toThrow(/not r0's address/);
    expect(() => checkPaymentRequest(pr('0x' + '66'.repeat(20)), 'p100', 'my.host')).not.toThrow();
    expect(Object.fromEntries(PACKS.map((p) => [p.id, { credits: p.credits, units: String(Math.round(p.usd * 1e6)) }]))).toEqual(PACK_PRICES);
  });
});

describe('MAIN2: a mainnet payment request', () => {
  const good = () => ({ accepts: [{ scheme: 'exact', network: 'eip155:8453', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', amount: PACK_PRICES.p100.units, maxTimeoutSeconds: 300, payTo: '0x' + '44'.repeat(20) }] });
  it('is refused by r0 own deployment while no mainnet payee is pinned in the code; checked like a test one elsewhere', () => {
    expect(() => checkPaymentRequest(good(), 'p100', 'app.r0.computer', 'main')).toThrow(/not r0's address/);
    expect(() => checkPaymentRequest(good(), 'p100', 'localhost', 'main')).not.toThrow();
    expect(() => checkPaymentRequest({ accepts: [{ ...good().accepts[0], network: PAY_NETWORK, asset: PAY_ASSET }] }, 'p100', 'localhost', 'main')).toThrow(/not a payment on Base\)/);
    expect(() => checkPaymentRequest({ accepts: [{ ...good().accepts[0], asset: PAY_ASSET }] }, 'p100', 'localhost', 'main')).toThrow(/another token/);
    expect(() => checkPaymentRequest(good(), 'p100', 'localhost')).toThrow(/Base Sepolia/); // a mainnet request is never signed as a test one
    expect(R0_PAY_TO).toMatch(/^0x/);
  });
});
