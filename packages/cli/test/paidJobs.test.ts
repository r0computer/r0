// X402-live: the SDK side of the x402 shelf against the real gateway code in this process (simulated enclave, a
// pretend facilitator that moves no money, the real x402 client signing with a throwaway key).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodePaymentSignatureHeader } from '@x402/core/http';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { Main2Guard } from '../../gateway/src/main2.ts';
import { notarySaleRoutes } from '../../gateway/src/notarySale.ts';
import { checkSaleRoutes } from '../../gateway/src/checkSale.ts';
import { createPaidJob } from '../../gateway/src/x402Job.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { randomBytes, bytesToHex, hexToBytes } from '../../attest/src/bytes.ts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { paidNotary, paidCheck, paidJob } from '../src/paidJobs.ts';
import { checkJobPaymentRequest, R0_PAY_TO } from '../../attest/src/payCheck.ts';
import { R0 } from '../src/client.ts';

const API = 'http://gw/api';
const key = ('0x' + bytesToHex(randomBytes(32))) as `0x${string}`;
const H = '0x' + 'ab'.repeat(32);
const PAY_TO = '0x' + '11'.repeat(20);
const MAIN_PAY_TO = '0x' + '33'.repeat(20);

async function gateway(o: { notaryPrice?: string; flaky?: number; main?: boolean; onBase?: () => boolean } = {}) {
  setLogSink(() => {});
  let n = 0;
  const fac = {
    calls: [] as string[],
    async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }, { x402Version: 2, scheme: 'exact', network: 'eip155:8453' }], extensions: [], signers: {} } as any; },
    async verify(p: any) { this.calls.push('verify'); return { isValid: true, payer: p?.payload?.authorization?.from } as any; },
    async settle() { this.calls.push('settle'); n++; return { success: true, transaction: '0x' + n.toString(16).padStart(64, '0'), network: 'eip155:84532' } as any; },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0paid-'));
  const chain: any = { writable: false, info: { network: 'base', chainId: 8453, anchor: '0x9a9ca74d4927d2b8636e1faaf253b30f5fe58a55' } };
  const book = new ReceiptBook(dir, ('0x' + bytesToHex(randomBytes(32))) as any, () => chain, bytesToHex(randomBytes(32)));
  const issuer = await CreditIssuer.create();
  const gk = await loadOrCreateGatewayKey();
  const keylog = new KeyLog(path.join(dir, 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  keylog.add('receipt-signer', book.signer);
  const secret = '44'.repeat(32), notaryKey = bytesToHex(ed25519.getPublicKey(hexToBytes(secret)));
  const cap = (n: string) => new Main2Guard(path.join(dir, n + '.jsonl'), path.join(dir, n + '-off'), Date.now, { walletUsdPerDay: 0.5, totalUsdPerDay: 5 }, n, n);
  const mainCap = cap('main2');
  const notary = notarySaleRoutes({ book, chain: () => chain.info, secret: () => secret, publicKey: notaryKey, payTo: PAY_TO, facilitator: fac as any, dir: path.join(dir, 'jobs'), cap: cap('notary'),
    ...(o.main ? { main: { payTo: MAIN_PAY_TO, facilitator: fac as any, cap: mainCap, confirmTries: 2, confirmWaitMs: 1, lookup: {
      // X402-mainnet: what Base shows; onBase() false = the facilitator said settled, the chain does not show it (yet)
      async height() { return 1n; },
      async paid() { return o.onBase?.() === false ? undefined : '0x' + n.toString(16).padStart(64, '0'); },
      async confirm() { return o.onBase?.() ?? true; },
    } } } : {}) });
  const check = checkSaleRoutes({ deps: { upstream: { models: () => [] } } as any, publicKey: 'k', payTo: PAY_TO, facilitator: fac as any, dir: path.join(dir, 'jobs'), cap: cap('check') });
  const dearer = o.notaryPrice ? createPaidJob<{ hash: string }>({ name: 'notary2', price: o.notaryPrice, usd: 0.02, payTo: PAY_TO, facilitator: fac as any, url: 'x', description: 'x', parse: () => ({ hash: H }), run: async () => ({ ok: true, body: {} }), cap: cap('n2'), dir: path.join(dir, 'jobs') }) : undefined;
  const headers: string[] = [];
  let flaky = o.flaky ?? 0;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000,
    extraRoutes: { ...book.routes(), ...keylog.routes(), ...notary, ...check,
      'POST /notary': async (r: any) => {
        if (r.via !== 'ohttp') throw new Error('a paid job must come through the relay');
        const h = r.headers['payment-signature'];
        if (h) { headers.push(h); if (flaky > 0) { flaky--; return { status: 503, headers: { 'content-type': 'application/json' }, body: { error: 'the payment\'s outcome is not known yet; send the same request again in a minute (nothing is charged twice)' } }; } }
        return dearer ? dearer.handle(r) : notary['POST /notary'](r);
      },
      ...(notary['POST /notary/base'] ? { 'POST /notary/base': async (r: any) => { const h = r.headers['payment-signature']; if (h) headers.push(h); return notary['POST /notary/base'](r); } } : {}) }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
  return { f: inProcessFetch(app.handle, 'agent-machine'), fac, headers, notaryKey, notary, mainCap };
}

describe('X402-live: SDK paid jobs', () => {
  it('a timestamp: one signed payment of exactly the pinned price, through the relay, and the note checked here', async () => {
    const g = await gateway();
    const r = await paidNotary({ api: API, fetchImpl: g.f, privateKey: key, hash: H.toUpperCase().replace('0X', '0x'), key: g.notaryKey });
    expect(r.result.note.hash).toBe(H);
    expect(r.status.noteValid).toBe(true);
    expect(r.status.outcome.state).toBe('pending');
    expect(r.payment).toMatchObject({ network: 'eip155:84532', testNetwork: true, tx: expect.stringMatching(/^0x0+1$/) });
    expect(r.result.payment).toBeUndefined();
    expect(g.fac.calls).toEqual(['verify', 'settle']);
    const p: any = decodePaymentSignatureHeader(g.headers[0]);
    expect(p.accepted.amount).toBe('10000');
    expect(p.payload.authorization.value).toBe('10000');
    expect(g.headers).toHaveLength(1);
  });
  it('an unclear outcome: the same signed payment is sent again, never a second one', async () => {
    const g = await gateway({ flaky: 2 });
    const r = await paidNotary({ api: API, fetchImpl: g.f, privateKey: key, hash: H, wait: async () => {} });
    expect(r.result.note.hash).toBe(H);
    expect(g.headers).toHaveLength(3);
    expect(new Set(g.headers).size).toBe(1);
    expect(g.fac.calls.filter((c) => c === 'settle')).toHaveLength(1);
  });
  it('gives up after its tries and says the same payment still gets the result', async () => {
    const g = await gateway({ flaky: 9 });
    await expect(paidNotary({ api: API, fetchImpl: g.f, privateKey: key, hash: H, wait: async () => {}, tries: 2 })).rejects.toThrow(/same payment for 7 days/);
    expect(g.fac.calls).toEqual([]);
  });
  it('a higher price than this code pins is refused before anything is signed', async () => {
    const g = await gateway({ notaryPrice: '$0.02' });
    await expect(paidNotary({ api: API, fetchImpl: g.f, privateKey: key, hash: H })).rejects.toThrow(/another amount.*nothing was signed/);
    expect(g.headers).toEqual([]);
    expect(g.fac.calls).toEqual([]);
  });
  it('a job r0 refuses costs nothing: no settle, the reason comes back', async () => {
    const g = await gateway();
    await expect(paidCheck({ api: API, fetchImpl: g.f, privateKey: key, model: 'not/listed' })).rejects.toThrow(/Nothing was charged/);
    expect(g.fac.calls).not.toContain('settle');
  });
  it('bad input is refused here, before any request', async () => {
    await expect(paidNotary({ api: API, privateKey: key, hash: '0x12' })).rejects.toThrow(/64 hex/);
    await expect(paidJob({ api: API }, 'notary', { hash: H })).rejects.toThrow(/privateKey or wallet.*nothing was paid/);
  });
  it('R0: r0.paid needs a paying wallet', async () => {
    await expect(new R0({ free: true, api: API }).paid.notary(H)).rejects.toThrow(/give privateKey or wallet.*Nothing was paid/);
    const g = await gateway();
    const r = await new R0({ privateKey: key, api: API, fetchImpl: g.f, creditsFile: false }).paid.notary(H);
    expect(r.result.note.hash).toBe(H);
  });
});

describe('X402-live: what a device signs for a job', () => {
  const pr = (a: Record<string, unknown> = {}) => ({ accepts: [{ scheme: 'exact', network: 'eip155:84532', asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', amount: '50000', maxTimeoutSeconds: 300, payTo: R0_PAY_TO, ...a }] });
  it('exactly the pinned price, token, network and, from r0, r0\'s address', () => {
    expect(() => checkJobPaymentRequest(pr(), 'report', 'app.r0.computer')).not.toThrow();
    expect(() => checkJobPaymentRequest(pr({ amount: '50001' }), 'report', 'app.r0.computer')).toThrow(/another amount/);
    expect(() => checkJobPaymentRequest(pr(), 'check', 'app.r0.computer')).toThrow(/another amount/);
    expect(() => checkJobPaymentRequest(pr({ payTo: PAY_TO }), 'report', 'APP.r0.computer.')).toThrow(/not r0's address/);
    expect(() => checkJobPaymentRequest(pr({ payTo: PAY_TO }), 'report', 'my-gateway.example')).not.toThrow();
    expect(() => checkJobPaymentRequest(pr({ network: 'eip155:8453' }), 'report', 'app.r0.computer')).toThrow(/Base Sepolia/);
    expect(() => checkJobPaymentRequest(pr({ maxTimeoutSeconds: 86400 }), 'report', 'app.r0.computer')).toThrow(/too long/);
    expect(() => checkJobPaymentRequest({ accepts: [...pr().accepts, ...pr().accepts] }, 'report', 'app.r0.computer')).toThrow(/exactly one/);
    expect(() => checkJobPaymentRequest(pr(), 'credits', 'app.r0.computer')).toThrow(/unknown job/);
  });
  it('the pins equal the gateway\'s prices', async () => {
    const { PRICES } = await import('../../gateway/src/x402Prices.ts');
    const { JOB_PRICES } = await import('../../attest/src/payCheck.ts');
    for (const k of ['check', 'notary', 'report'] as const) expect(JOB_PRICES[k]).toBe(String(Math.round(PRICES[k].usd * 1e6)));
  });
});

describe('X402-live: r0 buy (CLI)', () => {
  it('notary --file: hashes here, pays once, saves the note (0600) and names the transaction', async () => {
    const { main } = await import('../src/r0.ts');
    const g = await gateway();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0buy-'));
    fs.writeFileSync(path.join(dir, 'k'), key.slice(2), { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'work.txt'), 'my work');
    const lines: string[] = [];
    const code = await main(['buy', 'notary', '--file', path.join(dir, 'work.txt'), '--key-file', path.join(dir, 'k'), '--out', path.join(dir, 'n.json'), '--api', API], (s) => lines.push(s), g.f);
    const text = lines.join('\n');
    expect(code).toBe(0);
    const { createHash } = await import('node:crypto');
    const h = '0x' + createHash('sha256').update('my work').digest('hex');
    expect(text).toContain(h);
    expect(text).not.toContain('my work\n');
    expect(text).toMatch(/transaction 0x0+1/);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'n.json'), 'utf8')).note.hash).toBe(h);
    expect(fs.statSync(path.join(dir, 'n.json')).mode & 0o777).toBe(0o600);
    expect(await main(['buy', 'credits', 'x'], () => {}, g.f)).toBe(2);
    expect(await main(['buy', 'notary', h], () => {}, g.f)).toBe(2); // no key file
  });
});

describe('X402-live (b): the jobs on Base mainnet, behind MAIN2', () => {
  it('closed gate: no mainnet route; the GET says it is not sold on Base; the SDK says nothing was paid', async () => {
    const g = await gateway();
    expect(g.notary['POST /notary/base']).toBeUndefined();
    const info: any = await g.notary['GET /notary']({} as any);
    expect(info.body.mainnet).toMatch(/not sold for real USDC on Base yet/);
    await expect(paidNotary({ api: API, fetchImpl: g.f, privateKey: key, hash: H, network: 'base' })).rejects.toThrow(/nothing was paid: this r0 server does not sell the notary for real USDC on Base/);
    expect(g.fac.calls).toEqual([]);
  });
  it('open gate: /notary/base asks for USDC on Base to the mainnet payee, books into the mainnet ledger, says it is not the test network', async () => {
    const g = await gateway({ main: true });
    const r = await new R0({ privateKey: key, network: 'base', api: API, fetchImpl: g.f, creditsFile: false }).paid.notary(H);
    expect(r.payment).toMatchObject({ network: 'eip155:8453', testNetwork: false });
    const p: any = decodePaymentSignatureHeader(g.headers.at(-1)!);
    expect(p.accepted).toMatchObject({ network: 'eip155:8453', payTo: MAIN_PAY_TO, amount: '10000', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' });
    expect(g.mainCap.ledger()).toHaveLength(1);
    const info: any = await g.notary['GET /notary']({} as any);
    expect(info.body.mainnet).toMatchObject({ route: 'https://app.r0.computer/api/notary/base', network: 'eip155:8453', payTo: MAIN_PAY_TO });
  });
  it('X402-mainnet: a settlement Base does not show is not booked and gives no result; the SDK sends the same payment again and it is booked once', async () => {
    let shows = false, between: any;
    const g = await gateway({ main: true, onBase: () => shows });
    const r = await paidNotary({ api: API, fetchImpl: g.f, privateKey: key, hash: H, network: 'base', tries: 2, wait: async () => {
      // after the first answer (503): nothing booked, but the nonce was recorded before the payment went out
      between = { ledger: g.mainCap.ledger().length, intents: g.mainCap.intents() };
      shows = true;
    } });
    expect(between.ledger).toBe(0);
    expect(between.intents).toHaveLength(1);
    expect(between.intents[0]).toMatchObject({ from: expect.stringMatching(/^0x[0-9a-f]{40}$/), nonce: expect.stringMatching(/^0x[0-9a-f]{64}$/), usd: 0.01 });
    expect(r.payment).toMatchObject({ network: 'eip155:8453', testNetwork: false });
    expect(g.headers.slice(-2)[0]).toBe(g.headers.slice(-2)[1]);      // the same signed payment, never a second one
    expect(g.mainCap.ledger()).toHaveLength(1);
    expect(g.mainCap.intents()).toHaveLength(1);
  });
  it('from r0\'s own hosts a mainnet job payment must pay the owner\'s pinned payee, and nothing else', async () => {
    const { R0_MAIN_PAY_TO } = await import('../../attest/src/payCheck.ts');
    expect(R0_MAIN_PAY_TO).toBe('0xCD5fe0B274E99241eE4b42BCD99d8B20B10054B5');
    const a = { scheme: 'exact', network: 'eip155:8453', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', amount: '10000', maxTimeoutSeconds: 300, payTo: MAIN_PAY_TO };
    expect(() => checkJobPaymentRequest({ accepts: [a] }, 'notary', 'app.r0.computer', 'main')).toThrow(/not r0's address/);
    for (const host of ['app.r0.computer', 'API.r0.computer.']) expect(() => checkJobPaymentRequest({ accepts: [{ ...a, payTo: R0_MAIN_PAY_TO.toLowerCase() }] }, 'notary', host, 'main')).not.toThrow();
    expect(() => checkJobPaymentRequest({ accepts: [{ ...a, payTo: R0_MAIN_PAY_TO, amount: '20000' }] }, 'notary', 'app.r0.computer', 'main')).toThrow(/amount/);
    expect(() => checkJobPaymentRequest({ accepts: [{ ...a, payTo: '0xd3a062b3753Cda79375A11cb62444FE7aC0890a3' }] }, 'notary', 'app.r0.computer', 'main')).toThrow(/not r0's address/); // the test payee is not the mainnet one
    expect(() => checkJobPaymentRequest({ accepts: [a] }, 'notary', 'my-gateway.example', 'main')).not.toThrow();
    expect(() => checkJobPaymentRequest({ accepts: [{ ...a, network: 'eip155:84532' }] }, 'notary', 'my-gateway.example', 'main')).toThrow(/not a payment on Base/);
  });
  it('r0 buy --network base: says it is real USDC on Base, how much, to whom and from which wallet; pays only with --yes', async () => {
    const { main } = await import('../src/r0.ts');
    const g = await gateway({ main: true });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0buymain-'));
    fs.writeFileSync(path.join(dir, 'k'), key.slice(2), { mode: 0o600 });
    const { privateKeyToAccount } = await import('viem/accounts');
    const lines: string[] = [];
    const args = ['buy', 'notary', H, '--key-file', path.join(dir, 'k'), '--out', path.join(dir, 'n.json'), '--network', 'base', '--api', API];
    expect(await main(args, (s) => lines.push(s), g.f)).toBe(2);                         // no terminal, no --yes
    const said = lines.join('\n');
    expect(said).toContain("This pays 0.01 real USDC on Base (mainnet, not a test network)");
    expect(said).toContain(privateKeyToAccount(key).address);
    // a server that is not r0 names its own address, which this program cannot check: it says so instead of naming r0's
    expect(said).toContain('to the address that server names (gw is not r0: its address is not checked by this program)');
    expect(said).not.toContain('0xCD5fe0B274E99241eE4b42BCD99d8B20B10054B5');
    expect(said).toMatch(/Not paid: add --yes/);
    expect(g.fac.calls).toEqual([]); expect(g.headers).toEqual([]);                     // nothing signed, nothing sent
    lines.length = 0;
    expect(await main([...args, '--yes'], (s) => lines.push(s), g.f)).toBe(0);
    expect(lines.join('\n')).toMatch(/paid with real USDC on Base: transaction 0x/);
    expect(g.mainCap.ledger()).toHaveLength(1);
    expect(await main(['buy', 'notary', H, '--key-file', path.join(dir, 'k'), '--network', 'mainnet', '--yes', '--api', API], () => {}, g.f)).toBe(2);
    // against r0 itself it names the owner's pinned payee; without --yes it stops before any request
    const r0lines: string[] = []; let asked = 0;
    expect(await main(['buy', 'check', 'm', '--key-file', path.join(dir, 'k'), '--network', 'base', '--api', 'https://app.r0.computer/api'], (s) => r0lines.push(s), (async () => { asked++; throw new Error('no network'); }) as any)).toBe(2);
    expect(r0lines.join('\n')).toContain("This pays 0.01 real USDC on Base (mainnet, not a test network)");
    expect(r0lines.join('\n')).toContain("to r0's address 0xCD5fe0B274E99241eE4b42BCD99d8B20B10054B5");
    expect(asked).toBe(0);
  });
  it('the job core refuses mainnet unless the gate passes it in', async () => {
    expect(() => createPaidJob({ name: 'x', price: '$0.01', usd: 0.01, payTo: PAY_TO, network: 'eip155:8453', url: 'x', description: 'x', parse: () => ({}), run: async () => ({ ok: true, body: {} }), cap: {} as any, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'r0m-')) })).toThrow(/only Base Sepolia/);
  });
});
