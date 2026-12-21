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
import { decodePaymentRequiredHeader, encodePaymentRequiredHeader } from '@x402/core/http';

vi.setConfig({ testTimeout: 20_000 }); // a pack is 100 blind signatures
let f: typeof fetch, fac: any, payHeaders: string[];
beforeAll(async () => { ({ f, fac, payHeaders } = await paidGateway()); });

describe('what a wallet is asked to sign', () => {
  const source = (pool: TokenPool, g = f) => x402Credits({ api: API, fetchImpl: g, privateKey: key, pool });
  it('a changed payment request is not signed, and a credit key that is not in the key log buys nothing', async () => {
    const paid = payHeaders.length;
    const tamper = (change: (a: any) => void) => (async (u: any, i?: any) => { const r = await f(u, i); if (r.status !== 402) return r; const pr: any = decodePaymentRequiredHeader(r.headers.get('payment-required')!); change(pr); return new Response('{}', { status: 402, headers: { 'payment-required': encodePaymentRequiredHeader(pr) } }); }) as typeof fetch;
    for (const c of [(p: any) => { p.accepts[0].amount = '1000000'; }, (p: any) => { p.accepts[0].asset = '0x' + '77'.repeat(20); }, (p: any) => { p.accepts[0].maxTimeoutSeconds = 315360000; }, (p: any) => { p.accepts[0].network = 'eip155:8453'; }, (p: any) => { p.accepts.push(p.accepts[0]); }])
      await expect(source(new TokenPool(), tamper(c)).take(1)).rejects.toThrow(/nothing was signed/);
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
