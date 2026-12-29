// X3: the client for programs (new R0(...)), against the real gateway code with the simulated enclave.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TokenPool, plainError } from '../src/agent.ts';
import { R0, R0Error } from '../src/client.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { createPayments } from '../../gateway/src/x402.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { verifyReceiptLocal } from '../../attest/src/receiptCheck.ts';
import { privateKeyToAccount } from 'viem/accounts';
import { decodePaymentSignatureHeader } from '@x402/core/http';

vi.setConfig({ testTimeout: 20_000 }); // a pack is 100 blind signatures: slow while the whole suite runs in parallel
const API = 'http://gw/api';
let f: typeof fetch, signer = '', pq = '', codes: any;
const fac = {
  calls: [] as any[],
  async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; },
  async verify(p: any) { this.calls.push(['verify', p]); return { isValid: true, payer: p?.payload?.authorization?.from } as any; },
  async settle() { this.calls.push(['settle']); return { success: true, transaction: '0xtx', network: 'eip155:84532' } as any; },
};
const payHeaders: string[] = [];

beforeAll(async () => {
  setLogSink(() => {});
  const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  signer = book.signer; pq = book.pqKeyId;
  const issuer = await CreditIssuer.create();
  const gk = await loadOrCreateGatewayKey();
  const keylog = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-kl-')), 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  keylog.add('receipt-signer', book.signer);
  keylog.add('receipt-pq-key', book.pqKeyId);
  const pay = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac as any });
  const { CodeBook } = await import('../../gateway/src/creditCodes.ts');
  codes = new CodeBook(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-codes-')), 'codes.json'));
  const app = createApp({ codes, upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000,
    extraRoutes: { ...book.routes(), ...keylog.routes(), ...pay.routes,
      // U-buyrelay: purchases reach the gateway sealed, so they are recorded here and not on the way.
      'POST /credits/buy': async (r: any) => { if (r.via !== 'ohttp' || r.ip) throw new Error('a purchase must come through the relay'); const h = r.headers['payment-signature']; if (h) payHeaders.push(h); return pay.routes['POST /credits/buy'](r); } }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
  f = inProcessFetch(app.handle, 'agent-machine');
});

const key = ('0x' + bytesToHex(randomBytes(32))) as `0x${string}`;
const ask = [{ role: 'user', content: 'What is a receipt?' }];
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0sdk-')), 'c', 'credits.json');

describe('X3 client', () => {
  it('answers in the OpenAI shape, pays with x402 and brings a receipt that checks out', async () => {
    const file = tmp(), r0 = new R0({ privateKey: key, api: API, fetchImpl: f, creditsFile: file });
    const res = await r0.chat.completions.create({ messages: ask });
    expect(res).toMatchObject({ object: 'chat.completion', choices: [{ message: { role: 'assistant' }, finish_reason: 'stop' }], r0: { verification: { state: 'demo' } } });
    expect(res.choices[0].message.content!.length).toBeGreaterThan(5);
    const c = await verifyReceiptLocal(res.r0.receipt!, signer, pq);
    expect(c.filter((x) => x.status === 'fail')).toEqual([]);
    expect(res.r0.receipt!.content!.messages).toEqual(ask);
    expect(payHeaders).toHaveLength(1);
    const pay: any = decodePaymentSignatureHeader(payHeaders[0]);
    expect(pay.accepted.network).toBe('eip155:84532');
    // unspent credits are kept, privately, and used by the next client without a new payment
    expect(fs.statSync(file).mode & 0o777).toBe(0o600); expect(fs.readFileSync(file, 'utf8')).not.toContain(key.slice(2));
    await new R0({ privateKey: key, api: API, fetchImpl: f, creditsFile: file }).chat.completions.create({ messages: ask });
    expect(payHeaders).toHaveLength(1);
  });
  it('NIGHT-4ah: a model r0 does not list is model_not_found with the closest ids, in models.verify and in chat', async () => {
    const r0 = new R0({ free: true, api: API, fetchImpl: f });
    const id = (await r0.models.list()).data[0].id;
    for (const p of [r0.models.verify(id.toUpperCase()), r0.chat.completions.create({ model: id.toUpperCase(), messages: ask })]) {
      const e: any = await p.catch((x) => x);
      expect(e).toBeInstanceOf(R0Error);
      expect(e).toMatchObject({ code: 'model_not_found', status: 404, type: 'invalid_request_error' });
      expect(e.message).toMatch(/^r0 does not list that model now: .* Did you mean /); expect(e.message).toContain(`Did you mean ${id}?`);
    }
  });

  it('streams chunks; the last one holds the receipt', async () => {
    const r0 = new R0({ free: true, api: API, fetchImpl: f });
    let text = '', last: any, n = 0;
    for await (const c of await r0.chat.completions.create({ messages: ask, stream: true })) { text += c.choices[0].delta.content ?? ''; last = c; n++; }
    expect(n).toBeGreaterThan(2); expect(last.choices[0].finish_reason).toBe('stop');
    expect(last.r0.receipt.content.answer).toBe(text);
  });
  it('C-launch: onFreeLeft is told how many free credits are left after a free claim', async () => {
    const seen: number[] = [];
    const r0 = new R0({ free: true, api: API, fetchImpl: f, onFreeLeft: (n) => seen.push(n) });
    await r0.chat.completions.create({ messages: ask });
    expect(seen.length).toBe(1); expect(Number.isInteger(seen[0])).toBe(true); expect(seen[0]).toBeGreaterThanOrEqual(0);
  });
  it('leaving the loop, or the caller\'s signal, stops the request without an unhandled error', async () => {
    const bad: unknown[] = [], on = (e: unknown) => bad.push(e); process.on('unhandledRejection', on);
    const r0 = new R0({ free: true, api: API, fetchImpl: f });
    let n = 0;
    for await (const _ of await r0.chat.completions.create({ messages: ask, stream: true })) { n++; break; }
    expect(n).toBe(1);
    const c = new AbortController(); c.abort();
    await expect(r0.chat.completions.create({ messages: ask }, { signal: c.signal })).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 300)); process.off('unhandledRejection', on);
    expect(bad).toEqual([]);
  });
  it('a failed check throws, plain and streamed, and no credit is spent', async () => {
    const pool = new TokenPool(); pool.add(['a', 'b', 'c']);
// a configuration with a receipt key that r0's public key log does not know
    const cut = (async (u: any, i?: any) => { const r = await f(u, i); return String(u).endsWith('/config') ? Response.json({ ...(await r.json() as any), receiptSigner: '0x' + '22'.repeat(20) }) : r; }) as typeof fetch;
    const r0 = new R0({ tokens: { take: async (k) => pool.take(k)!, left: () => pool.left() }, api: API, fetchImpl: cut });
    const e: any = await r0.chat.completions.create({ messages: ask }).catch((x) => x);
    expect(e).toBeInstanceOf(R0Error); expect(e).toMatchObject({ type: 'r0_verification_failed', status: 503 });
    await expect((async () => { for await (const _ of await r0.chat.completions.create({ messages: ask, stream: true })); })()).rejects.toMatchObject({ type: 'r0_verification_failed' });
    expect(pool.left()).toBe(3);
  });
  it('X3e: a wallet that signs itself pays, and credits live in the caller\'s store', async () => {
    const acc = privateKeyToAccount(key), asked: any[] = []; let text: string | undefined; const n = payHeaders.length;
    const o = { wallet: { address: acc.address, signTypedData: (m: any) => { asked.push(m); return acc.signTypedData(m); } }, creditsStore: { load: () => text, save: (t: string) => { text = t; } }, api: API, fetchImpl: f };
    const res = await new R0(o).chat.completions.create({ messages: ask });
    expect(res.r0.receipt).toBeTruthy(); expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ primaryType: 'TransferWithAuthorization', domain: { chainId: 84532 } });
    const left = JSON.parse(text!).tokens.length; expect(left).toBeGreaterThan(50);
    await new R0(o).chat.completions.create({ messages: ask }); // the next page load: same credits, no new signature
    expect(asked).toHaveLength(1); expect(payHeaders).toHaveLength(n + 1); expect(JSON.parse(text!).tokens.length).toBe(left - 1);
  });
  it('spends existing credits without a wallet, takes a given credit in once, and never buys', async () => {
    const paid = tmp(); await new R0({ privateKey: key, api: API, fetchImpl: f, creditsFile: paid }).chat.completions.create({ messages: ask });
    const [a, b] = JSON.parse(fs.readFileSync(paid, 'utf8')).tokens as string[], file = tmp(), n = payHeaders.length;
    const make = (credits: string[] | true) => new R0({ credits, api: API, fetchImpl: f, creditsFile: file }), left = () => JSON.parse(fs.readFileSync(file, 'utf8')).tokens;
    expect((await make([a, b, a]).chat.completions.create({ messages: ask })).r0.receipt).toBeTruthy(); expect(left()).toHaveLength(1);
    await make([a, b]).chat.completions.create({ messages: ask }); expect(left()).toHaveLength(0); // the same settings after a restart: the spent one does not come back
    for (const c of [[a, b], true] as const) await expect(make(c as any).chat.completions.create({ messages: ask })).rejects.toThrow(/needs 1 credit and 0 are left/);
    await expect(make(['nonsense']).chat.completions.create({ messages: ask })).rejects.toThrow(/not an r0 credit/);
    expect(() => make([])).toThrow(/credits must be/); expect(payHeaders).toHaveLength(n);
  });
  it('says what is wrong with the options without repeating a key', async () => {
    expect(() => new R0({} as any)).toThrow(/exactly one/); expect(() => new R0({ free: true, privateKey: key })).toThrow(/exactly one/);
    try { new R0({ privateKey: '0xSECRETKEY' as any }); expect.unreachable(); } catch (e: any) { expect(e.message).toMatch(/64 hex/); expect(e.message).not.toContain('SECRET'); }
    const r0 = new R0({ free: true, api: API, fetchImpl: f });
    await expect(r0.chat.completions.create({ messages: [] })).rejects.toMatchObject({ type: 'invalid_request_error', status: 400 });
    expect((await r0.models.list()).data.length).toBeGreaterThan(0);
  });
  it('NIGHT-48c: a connection that goes silent before or during an answer ends in words, not after minutes', async () => {
    // Every body handed out goes quiet once `stall` is set (no bytes, no close), and a new request then gets no answer.
    let stall = false;
    const quiet = (sig?: AbortSignal | null) => new Promise<never>((_, no) => { const g = () => no(sig?.reason); if (sig?.aborted) g(); else sig?.addEventListener('abort', g, { once: true }); });
    const g = (async (i: any, init: RequestInit = {}) => {
      if (stall) return quiet(init.signal);
      const r = await f(i, init); if (!r.body) return r;
      const rd = r.body.getReader();
      return new Response(new ReadableStream<Uint8Array>({ async pull(c) { if (stall) return quiet(init.signal); const x = await rd.read(); if (x.done) c.close(); else c.enqueue(x.value); } }), { status: r.status, headers: r.headers });
    }) as typeof fetch;
    const r0 = new R0({ free: true, api: API, fetchImpl: g, stallMs: 400 } as any);
    const s: any = await r0.chat.completions.create({ messages: ask, stream: true });
    const t0 = Date.now(); let text = '';
    const e: any = await (async () => { for await (const c of s) { text += c.choices?.[0]?.delta?.content ?? ''; if (text) stall = true; } })().catch((x) => x);
    expect(text.length).toBeGreaterThan(0);
    expect(e).toBeInstanceOf(R0Error); expect(e.message).toMatch(/^The connection to r0 sent nothing for \d+ seconds, so r0 stopped waiting/);
    expect(e.message).toMatch(/Check the internet connection of this computer/);
    expect(e.code).toBe('stalled');
    expect(Date.now() - t0).toBeLessThan(5_000);
    const e2: any = await new R0({ free: true, api: API, fetchImpl: g, stallMs: 400 } as any).chat.completions.create({ messages: ask }).catch((x) => x);
    expect(e2).toBeInstanceOf(R0Error); expect(e2.message).toMatch(/^The connection to r0 sent nothing for/); expect(e2.code).toBe('stalled'); expect(e2.status).toBe(502);
  });
  it('a lost connection is told in words, before and during an answer', async () => {
    const down = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); };
    for (const stream of [false, true]) {
      const e: any = await (async () => { const r: any = await new R0({ free: true, api: API, fetchImpl: down as any }).chat.completions.create({ messages: ask, stream } as any); for await (const _ of r) { /* read */ } })().catch((x) => x);
      expect(e).toBeInstanceOf(R0Error); expect(e.message).toMatch(/^r0 could not be reached, or the connection broke off \(ENOTFOUND\)/); expect(e.message).not.toMatch(/not sent|nothing/);
    }
    expect(plainError(new TypeError('terminated'))).toMatch(/broke off \(terminated\)/);
    expect(plainError(new Error('the model fetch failed its check'))).toBe('the model fetch failed its check'); expect(plainError({})).toBe('failed');
  });
  it('every failed call is an R0Error with a plain sentence, not only the paid one', async () => {
    const r0 = new R0({ free: true, api: API, fetchImpl: f });
    for (const bad of [{}, null, [], 'x', { core: {} }, { core: {}, receiptHash: '0x1', r0: {} }, { core: {}, receiptHash: '0x1', r0: { signer: '0x1', signature: '0x1' }, r0pq: {} }] as any[]) {
      const e = await r0.receipts.verify(bad).then((r) => (r.ok ? 'passed' : 'failed'), (x) => x);
      if (typeof e === 'string') { expect(e).toBe('failed'); continue; } // has the shape of a receipt: its checks fail
      expect(e).toBeInstanceOf(R0Error); expect(e.type).toBe('invalid_request_error'); expect(e.message).toMatch(/not an r0 receipt|is not JSON/); // NIGHT-4x: text is read as JSON first
    }
    // NIGHT-4al: a line of the receipts file ({ at, model, receipt }) is read as its receipt (here one whose checks fail)
    const shaped = { core: {}, receiptHash: '0x1', r0: { signer: '0x1', signature: '0x1' }, r0pq: {} };
    const how = (x: any) => r0.receipts.verify(x).then((r) => (r.ok ? 'passed' : 'failed'), (e) => e.message);
    expect(await how(JSON.stringify({ at: 'now', model: 'm', receipt: shaped }))).toBe(await how(shaped));
    expect(await how(shaped)).toBe('failed');
    await expect(r0.models.verify('no/such-model')).rejects.toBeInstanceOf(R0Error);
    // r0 down or busy: an error, never an empty list
    for (const down of [async () => { throw new TypeError('fetch failed'); }, async () => Response.json({ error: 'busy' }, { status: 503 }), async () => new Response('<html>', { status: 200 })] as any[]) {
      const e: any = await new R0({ free: true, api: API, fetchImpl: down }).models.list().catch((x) => x);
      expect(e).toBeInstanceOf(R0Error); expect(e.type).toBe('r0_error'); expect(e.status).toBe(502); expect(e.message).toMatch(/r0 could not be reached/);
    }
  });
});

describe('free tier used up (X7, found by a fresh agent following agent.md)', () => {
  it('says so plainly with status 429, not as a server fault', async () => {
    const used: typeof fetch = (async (u: any, o?: any) => String(u).endsWith('/credits/free') ? new Response(JSON.stringify({ error: 'free credits for today are used up' }), { status: 429 }) : f(u, o)) as any;
    const e: any = await new R0({ free: true, api: API, fetchImpl: used }).chat.completions.create({ messages: ask }).catch((x) => x);
    expect(e).toBeInstanceOf(R0Error);
    expect(e.status).toBe(429);
    expect(e.code).toBe('free_credits_used_up'); // NIGHT-4ae
    expect(e.message).toMatch(/^Today's free credits are used up\. They reset at 00:00 UTC\. You can also use a code or buy credits\./);
    expect(e.message).toMatch(/Nothing was sent\. To go on now, pass the `code` option \(a credit code, r0c-\.\.\.\) or a wallet `privateKey` instead of `free: true` \(test USDC on Base Sepolia; add `network: 'base'` to pay real USDC on Base\): https:\/\/docs\.r0\.computer\/build\.html#options$/); // NIGHT-4a
  });
});

describe('U-codes: a credit code in the SDK', () => {
  it('claims the code once, through the relay, then answers with ordinary credits; a used code says so', async () => {
    const code = codes.add({ credits: 5 }), file = tmp();
    const r0 = new R0({ code, api: API, fetchImpl: f, creditsFile: file });
    const res = await r0.chat.completions.create({ messages: ask });
    expect(res.choices[0].message.content).toBeTruthy();
    expect(codes.list().find((c: any) => c.credits === 5).used).toBe(1);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(saved.tokens.length).toBe(5 - 1); // one answer cost one credit here
    expect(saved.buying ?? []).toEqual([]);
    await new R0({ code, api: API, fetchImpl: f, creditsFile: file }).chat.completions.create({ messages: ask }); // more credits left: the code is not asked for again
    expect(codes.list().find((c: any) => c.credits === 5).used).toBe(1);
    const other = new R0({ code, api: API, fetchImpl: f, creditsFile: tmp() });
    await expect(other.chat.completions.create({ messages: ask })).rejects.toThrow(/already used/);
    const one = codes.add({ credits: 1 }), r1 = new R0({ code: one, api: API, fetchImpl: f, creditsFile: tmp() });
    expect((await r1.chat.completions.create({ messages: ask })).choices[0].message.content).toBeTruthy(); // a one-credit code is used by the first request itself
    expect(() => new R0({ code, free: true } as any)).toThrow(/exactly one/);
  });
});

describe('NIGHT-54c: the same credit code on a second computer', () => {
  it('says on every call that the code was used and where its credits are, not only on the first', async () => {
    const code = codes.add({ credits: 4 }), a = tmp(), b = tmp();
    await new R0({ code, api: API, fetchImpl: f, creditsFile: a }).chat.completions.create({ messages: ask }); // computer A claims it
    const onB = new R0({ code, api: API, fetchImpl: f, creditsFile: b });
    for (let i = 0; i < 2; i++) {
      const e: any = await onB.chat.completions.create({ messages: ask }).catch((x) => x);
      expect(e.code).toBe('insufficient_credits');
      expect(e.message).toMatch(/the code gave no credits: This code was already used, on this computer or another one\. The credits it gave stay in the credits file where it was claimed \(~\/\.r0\/sdk-credits\.json on that computer, unless another file was named\): move that file here to spend them here$/);
    }
    expect(codes.list().find((c: any) => c.credits === 4).used).toBe(1); // asked once: the second call did not send the code again
    fs.mkdirSync(path.dirname(b), { recursive: true }); fs.renameSync(a, b); // the file moved from A to B
    expect((await onB.chat.completions.create({ messages: ask })).choices[0].message.content).toBeTruthy();
  });
  it('an unknown code says so on every call', async () => {
    const r = new R0({ code: 'r0c-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GG', api: API, fetchImpl: f, creditsFile: tmp() });
    for (let i = 0; i < 2; i++) await expect(r.chat.completions.create({ messages: ask })).rejects.toThrow(/the code gave no credits: This code is not known or no longer valid\.$/);
  });
});

describe('NIGHT-54d: the SDK in a container whose home cannot be written', () => {
  const root = typeof process.getuid === 'function' && process.getuid() === 0;
  it.skipIf(process.platform === 'win32' || root)('says which file and what to do (400, credits_file_not_writable) on every call; a code is not used', async () => {
    const ro = fs.mkdtempSync(path.join(os.tmpdir(), 'r0sdk-ro-')); fs.chmodSync(ro, 0o555);
    const ro2 = fs.mkdtempSync(path.join(os.tmpdir(), 'r0sdk-ro2-')); fs.mkdirSync(path.join(ro2, '.r0')); fs.chmodSync(path.join(ro2, '.r0'), 0o555);
    try {
      const saved = new R0({ credits: true, api: API, fetchImpl: f, creditsFile: path.join(ro, '.r0', 'sdk-credits.json') });
      for (let i = 0; i < 2; i++) {
        const e: any = await saved.chat.completions.create({ messages: ask }).catch((x) => x);
        expect(e).toBeInstanceOf(R0Error);
        expect([e.status, e.code]).toEqual([400, 'credits_file_not_writable']);
        expect(e.message).toMatch(/^r0 cannot write the credits file .*r0sdk-ro-.*sdk-credits\.json \(this program has no permission there\), as often in containers and CI jobs\. Nothing was sent\. .*\(SDK: creditsFile; /);
      }
      const code = codes.add({ credits: 3 });
      const e: any = await new R0({ code, api: API, fetchImpl: f, creditsFile: path.join(ro2, '.r0', 'sdk-credits.json') }).chat.completions.create({ messages: ask }).catch((x) => x);
      expect([e.status, e.code]).toEqual([400, 'credits_file_not_writable']);
      expect(e.message).not.toMatch(/nothing is bought without a wallet/);
      expect(codes.list().find((c: any) => c.credits === 3).used).toBe(0); // nothing claimed: the code still works where the file can be written
    } finally { fs.chmodSync(ro, 0o755); fs.chmodSync(path.join(ro2, '.r0'), 0o755); }
  });
});

describe('SDK-node: an old Node.js', () => {
  it('stops in the constructor with one plain error naming the Node version and Node.js 22', () => {
    for (const missing of ['fetch', 'crypto'] as const) {
      const keep = (globalThis as any)[missing];
      vi.stubGlobal(missing, undefined);
      try {
        let err: any;
        try { new R0({ free: true }); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(R0Error);
        expect(err.code).toBe('node_too_old');
        expect(err.message).toContain(`Node.js ${process.versions.node}`);
        expect(err.message).toMatch(/needs Node\.js 22 or newer \(this one has no (fetch|Web Crypto)\)\. Nothing was sent\./);
      } finally { vi.stubGlobal(missing, keep); }
    }
    expect(() => new R0({ free: true })).not.toThrow();
  });
});

