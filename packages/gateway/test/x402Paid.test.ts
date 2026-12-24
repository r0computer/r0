// U-settleunknown: a payment whose settlement result is missing; and nobody else can claim a used authorization.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { encodeEventTopics, encodeAbiParameters, parseAbi } from 'viem';
import { createPayments } from '../src/x402.ts';
import { paidLookup } from '../src/x402Paid.ts';
import { CreditIssuer } from '../src/credits.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url } from '../../attest/src/bytes.ts';
import { setLogSink } from '../src/log.ts';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader } from '@x402/core/http';
import { fullAuth } from './helpers.ts';

const payTo = '0x' + '11'.repeat(20), from = '0x' + '22'.repeat(20), nonce = '0x' + '33'.repeat(32), TX = '0x' + '44'.repeat(32);
let issuer: CreditIssuer, bodies: string[];
beforeAll(async () => {
  setLogSink(() => {});
  issuer = await CreditIssuer.create();
  bodies = await Promise.all([0, 1].map(async () => JSON.stringify({ requests: (await Promise.all(Array.from({ length: 100 }, () => prepareToken(issuer.publicKeyBytes)))).map((p) => b64url(p.request)) })));
});
/** A chain and a facilitator: `settle` decides what happens to the payment and what the gateway hears about it. */
function world(settle: (w: any) => any) {
  const w: any = { used: false, settles: 0, lookups: 0 };
  w.fac = { async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} }; },
    async verify() { return w.used ? { isValid: false, invalidReason: 'nonce_used' } : { isValid: true, payer: from }; },
    async settle() { w.settles++; return settle(w); } };
  w.lookup = { height: async () => 100n, paid: async () => { w.lookups++; return w.used ? TX : undefined; } };
  w.file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-paid-')), 'settled.txt');
  w.shop = () => {
    const h = createPayments(issuer, { payTo, network: 'eip155:84532', facilitator: w.fac, lookup: w.lookup, settledFile: w.file }).routes['POST /credits/buy'];
    const call = (body: string, headers = {}) => h({ method: 'POST', path: '/credits/buy', query: new URLSearchParams('pack=p100'), headers, body: new TextEncoder().encode(body), via: 'direct' } as any) as any;
    return async (body: string) => {
      const pr = decodePaymentRequiredHeader((await call(body)).headers['payment-required']);
      return call(body, { 'payment-signature': encodePaymentSignatureHeader({ x402Version: 2, accepted: pr.accepts[0], payload: { signature: '0x', authorization: fullAuth(pr.accepts[0], { from, nonce }) } } as any) });
    };
  };
  return w;
}

describe('U-settleunknown', () => {
  it('settled but the facilitator timed out: found onchain, credits issued', async () => {
    const w = world((x) => { x.used = true; throw new Error('timeout'); });
    const r = await w.shop()(bodies[0]);
    expect(r.status).toBe(200); expect(r.body.responses).toHaveLength(100); expect(r.body.tx).toBe(TX);
  });
  it('mined only after the answer, gateway restarted meanwhile: the next try finds it, without settling again', async () => {
    const w = world(() => { throw new Error('timeout'); });
    expect((await w.shop()(bodies[0])).status).toBe(503); // SEC-self (F8): a timeout is "not known yet", never "failed"
    w.used = true;
    const r = await w.shop()(bodies[0]);
    expect(r.status).toBe(200); expect(w.settles).toBe(1);
  });
  it('U-lookup: a failed lookup is "not known" (503), never "not paid"; without the chain height nothing is settled', async () => {
    const w = world((x) => { x.used = true; throw new Error('timeout'); });
    const paid = w.lookup.paid; w.lookup.paid = async () => { throw new Error('rpc down'); };
    expect((await w.shop()(bodies[0])).status).toBe(503);
    expect((await w.shop()(bodies[0])).status).toBe(503); // asked again later, also after a restart
    w.lookup.paid = paid;
    expect((await w.shop()(bodies[0])).status).toBe(200); expect(w.settles).toBe(1);
    const h = world(() => ({ success: true, transaction: TX, network: 'eip155:84532' })); h.lookup.height = async () => { throw new Error('rpc down'); };
    expect((await h.shop()(bodies[0])).status).toBe(503); expect(h.settles).toBe(0);
  });
  it('not paid: no credits', async () => {
    const w = world(() => ({ success: false, errorReason: 'insufficient_funds' }));
    const r = await w.shop()(bodies[0]);
    expect(r.status).toBe(402); expect(r.body.responses).toBeUndefined();
  });
  it('a used authorization seen onchain gives nobody else credits', async () => {
    const w = world((x) => { x.used = true; return { success: true, transaction: TX, network: 'eip155:84532', payer: from }; });
    expect((await w.shop()(bodies[0])).status).toBe(200);
    for (const s of [w.shop(), w.shop()]) expect((await s(bodies[1])).status).toBe(402);
    const never = world(() => { throw new Error('not reached'); }); never.used = true; // never verified by this gateway
    expect((await never.shop()(bodies[1])).status).toBe(402); expect(never.lookups).toBe(0);
  });
  it('one authorization with two requests at the same time pays for one of them only', async () => {
    const w = world(async (x) => { await new Promise((ok) => setTimeout(ok, 20)); if (x.used) return { success: false }; x.used = true; return { success: true, transaction: TX, network: 'eip155:84532' }; });
    const s = w.shop();
    const rs = await Promise.all([s(bodies[0]), s(bodies[1])]);
    expect(rs.map((r: any) => r.status).sort()).toEqual([200, 402]);
  });
  it('the lookup wants the transfer to r0 with the full amount in a successful transaction', async () => {
    const abi = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);
    const asset = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
    const asked: bigint[][] = []; // the real RPC refuses more than 200 blocks at once (seen 2026-12-21)
    const client = (to: string, value: bigint, status = 'success') => ({ getBlockNumber: async () => 5000n, getLogs: async (a: any) => { if (a.toBlock - a.fromBlock >= 200n) throw new Error('eth_getLogs is limited to a 200 range'); asked.push([a.fromBlock, a.toBlock]); return a.fromBlock <= 4700n && a.toBlock >= 4700n ? [{ transactionHash: TX }] : []; },
      getTransactionReceipt: async () => ({ status, logs: [{ address: asset, topics: encodeEventTopics({ abi, eventName: 'Transfer', args: { from: from as any, to: to as any } }), data: encodeAbiParameters([{ type: 'uint256' }], [value]) }] }) });
    const q = { from, nonce, asset, payTo, amount: '100000', block: 4100n };
    expect(await paidLookup('', client(payTo, 100000n)).paid(q)).toBe(TX);
    expect(asked).toEqual([[4090n, 4289n], [4290n, 4489n], [4490n, 4689n], [4690n, 4889n]]);
    expect(await paidLookup('', client(payTo, 99999n)).paid(q)).toBeUndefined();
    expect(await paidLookup('', client(from, 100000n)).paid(q)).toBeUndefined();
    expect(await paidLookup('', client(payTo, 100000n, 'reverted')).paid(q)).toBeUndefined();
  });
});
