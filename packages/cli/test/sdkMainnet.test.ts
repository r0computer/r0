// MAIN2-c (switched off): the SDK's network: 'base' setting buys credits with real USDC on Base mainnet, against the real
// gateway code with mainnet purchases open (a fake facilitator settles nothing). Credits are signed by the mainnet key
// (checked against the key log first), kept apart in the credits file and spent only by this setting; a gateway without
// mainnet sales is refused before anything is signed.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentHandler, x402Credits, TokenPool, MAIN_CREDIT_ORIGIN } from '../src/agent.ts';
import { R0, R0Error } from '../src/client.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { createPayments } from '../../gateway/src/x402.ts';
import { MAIN2_ORIGIN, Main2Guard } from '../../gateway/src/main2.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { issuerKeyId } from '../../attest/src/credits.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { decodePaymentSignatureHeader } from '@x402/core/http';

vi.setConfig({ testTimeout: 30_000 });
const API = 'http://gw/api';
const payHeaders: string[] = [];
const fac = (net: string) => ({
  async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: net }], extensions: [], signers: {} } as any; },
  async verify(p: any) { return { isValid: true, payer: p?.payload?.authorization?.from } as any; },
  async settle() { return { success: true, transaction: '0x' + 'cd'.repeat(32), network: net } as any; },
});

async function gateway(mainOpen: boolean, logMainKey = true) {
  setLogSink(() => {});
  const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0m-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  const issuer = await CreditIssuer.create(), main = await CreditIssuer.create({ origin: MAIN2_ORIGIN });
  const gk = await loadOrCreateGatewayKey();
  const keylog = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0m-kl-')), 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  if (logMainKey) keylog.add('main2-credit-key', main.publicKeyB64);
  keylog.add('receipt-signer', book.signer);
  keylog.add('receipt-pq-key', book.pqKeyId);
  const test = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac('eip155:84532') as any });
  const gd = fs.mkdtempSync(path.join(os.tmpdir(), 'r0m-guard-'));
  const guard = new Main2Guard(path.join(gd, 'ledger.jsonl'), path.join(gd, 'off'), Date.now, { walletUsdPerDay: 10, totalUsdPerDay: 100 });
  const mp = createPayments(main, { payTo: '0x' + '22'.repeat(20), network: 'eip155:8453', allowMainnet: true, prefix: '/credits/base', facilitator: fac('eip155:8453') as any, guard });
  const mainRoutes: Record<string, any> = mainOpen ? Object.fromEntries(Object.entries(mp.routes).map(([k, v]) => [k.replace(' /credits/', ' /credits/base/'), v])) : {};
  if (mainOpen) { const b = mainRoutes['POST /credits/base/buy']; mainRoutes['POST /credits/base/buy'] = (r: any) => { const h = r.headers['payment-signature']; if (h) payHeaders.push(h); return b(r); }; }
  const upstream = await MockUpstream.create(0);
  const app = createApp({ upstream, issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000, spendKeys: () => (mainOpen ? [main] : []),
    extraRoutes: { ...book.routes(), ...keylog.routes(), ...test.routes, ...mainRoutes },
    publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId, ...(mainOpen ? { main2: { key: main.publicKeyB64, network: 'eip155:8453', payTo: '0x' + '22'.repeat(20), packs: [], buy: '/credits/base/buy', limits: { walletUsdPerDay: 10, totalUsdPerDay: 100 } } } : {}) }) } as any);
  return { f: inProcessFetch(app.handle, 'agent-machine'), main, issuer };
}

const key = ('0x' + bytesToHex(randomBytes(32))) as `0x${string}`;
const post = (h: (r: Request) => Promise<Response>, body: unknown) =>
  h(new Request('http://127.0.0.1/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const ask = { messages: [{ role: 'user', content: 'hi' }] };
let open: Awaited<ReturnType<typeof gateway>>;
beforeAll(async () => { open = await gateway(true); });

describe("MAIN2-c: SDK network 'base'", () => {
  it('uses the same origin as the gateway', () => { expect(MAIN_CREDIT_ORIGIN).toEqual(MAIN2_ORIGIN); });

  it('buys a pack on Base with the mainnet key, spends it, and keeps it apart from test credits', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0m-pool-')), file = path.join(dir, 'credits.json');
    const pool = new TokenPool(file, fs), bought: number[] = [];
    const h = agentHandler({ api: API, fetchImpl: open.f, tokens: x402Credits({ api: API, fetchImpl: open.f, privateKey: key, pool, network: 'base', onBuy: (n) => bought.push(n) }) });
    expect((await post(h, ask)).status).toBe(200);
    expect(bought).toEqual([100]);
    const pay: any = decodePaymentSignatureHeader(payHeaders.at(-1)!);
    expect(pay.accepted.network).toBe('eip155:8453');
    expect(pay.accepted.asset.toLowerCase()).toBe('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
    // the Bazaar lists a resource only when the paying client echoes its discovery extension (research/x7-marketplaces.md)
    expect(pay.extensions?.bazaar).toBeTruthy();
    const mainId = issuerKeyId(open.main.publicKeyB64), testId = issuerKeyId(open.issuer.publicKeyB64);
    expect(pool.left(mainId)).toBeGreaterThan(90);
    expect(pool.left(testId)).toBe(0);
    // a test-network client on the same file does not spend the mainnet credits: it buys its own pack
    const tb: number[] = [];
    const ht = agentHandler({ api: API, fetchImpl: open.f, tokens: x402Credits({ api: API, fetchImpl: open.f, privateKey: key, pool: new TokenPool(file, fs), onBuy: (n) => tb.push(n) }) });
    const mainLeft = new TokenPool(file, fs).left(mainId);
    expect((await post(ht, ask)).status).toBe(200);
    expect(tb).toEqual([100]);
    expect(new TokenPool(file, fs).left(mainId)).toBe(mainLeft);
  });

  it('refuses before anything is signed when r0 does not sell on Base, or the mainnet key is not in the key log', async () => {
    const closed = await gateway(false), before = payHeaders.length;
    const t = x402Credits({ api: API, fetchImpl: closed.f, privateKey: key, pool: new TokenPool(), network: 'base' });
    await expect(t.take(1)).rejects.toThrow(/nothing was paid: this r0 server does not sell credits for real USDC/);
    const unlogged = await gateway(true, false);
    const u = x402Credits({ api: API, fetchImpl: unlogged.f, privateKey: key, pool: new TokenPool(), network: 'base' });
    await expect(u.take(1)).rejects.toThrow(/nothing was paid: the key that signs credits did not pass/);
    expect(payHeaders.length).toBe(before);
  });

  it('R0 checks the setting', () => {
    expect(() => new R0({ free: true, network: 'base' } as any)).toThrow(/network applies to privateKey or wallet only/);
    expect(() => new R0({ privateKey: key, network: 'mainnet' } as any)).toThrow(R0Error);
    expect(() => new R0({ privateKey: key, network: 'base' })).not.toThrow();
  });
});
