// W6: the agent API (`r0 serve`): OpenAI-compatible, E2EE through r0's SDK, paid with x402 blind credits, receipts.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentHandler, x402Credits, TokenPool, serve, freeUsedUp } from '../src/agent.ts';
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
import { decodePaymentSignatureHeader } from '@x402/core/http';

vi.setConfig({ testTimeout: 20_000 }); // a pack is 100 blind signatures: slow while the whole suite runs in parallel
const API = 'http://gw/api';
let f: typeof fetch, signer = '', pq = '';
const opened: any[] = [], direct: string[] = [];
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
  const upstream = await MockUpstream.create(0); upstream.opened = (p) => opened.push(p);
  const app = createApp({ upstream, issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000,
    extraRoutes: { ...book.routes(), ...keylog.routes(), ...pay.routes,
      // U-buyrelay: purchases reach the gateway sealed, so they are recorded here and not on the way.
      'POST /credits/buy': async (r: any) => { if (r.via !== 'ohttp' || r.ip) throw new Error('a purchase must come through the relay'); const h = r.headers['payment-signature']; if (h) payHeaders.push(h); return pay.routes['POST /credits/buy'](r); } }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
  const g = inProcessFetch(app.handle, 'agent-machine');
  f = ((u: any, i: any) => { direct.push(String(u)); return g(u, i); }) as typeof fetch;
});

const key = ('0x' + bytesToHex(randomBytes(32))) as `0x${string}`;
const post = (h: (r: Request) => Promise<Response>, body: unknown, headers: Record<string, string> = {}) =>
  h(new Request('http://127.0.0.1/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));

describe('W6 agent API', () => {
  it('lists models in the OpenAI shape', async () => {
    const h = agentHandler({ api: API, fetchImpl: f });
    const j: any = await (await h(new Request('http://127.0.0.1/v1/models'))).json();
    expect(j.object).toBe('list');
    expect(j.data[0]).toMatchObject({ object: 'model' });
    expect(typeof j.data[0].id).toBe('string');
  });

  it('NIGHT-4n: no credits left is 402 insufficient_credits (OpenAI clients do not retry it), plain and streamed', async () => {
    const h = agentHandler({ api: API, fetchImpl: f, tokens: x402Credits({ api: API, fetchImpl: f, pool: new TokenPool() }) });
    const models: any = await (await h(new Request('http://127.0.0.1/v1/models'))).json();
    const ask = { model: models.data[0].id, messages: [{ role: 'user', content: 'hi' }] };
    const r = await post(h, ask);
    const rb: any = await r.json(); expect(r.status, JSON.stringify(rb)).toBe(402);
    expect(rb.error).toMatchObject({ type: 'r0_error', code: 'insufficient_credits' });
    const s = await (await post(h, { ...ask, stream: true })).text();
    expect(s).toContain('"code":"insufficient_credits"'); expect(s.trim().endsWith('data: [DONE]')).toBe(true);
    // the SDK hands the code on
    const { R0, R0Error } = await import('../src/client.ts');
    const r0 = new R0({ credits: true, api: API, fetchImpl: f, creditsFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0n4n-')), 'credits.json') });
    const e: any = await r0.chat.completions.create(ask).catch((x) => x);
    expect(e).toBeInstanceOf(R0Error); expect(e.code, JSON.stringify({ m: e.message, s: e.status, t: e.type })).toBe('insufficient_credits'); expect(e.status).toBe(402);
    const e2: any = await (async () => { for await (const _ of await r0.chat.completions.create({ ...ask, stream: true })) { /* none */ } })().catch((x) => x);
    expect(e2).toBeInstanceOf(R0Error); expect(e2.code).toBe('insufficient_credits'); expect(e2.status).toBe(402);
  });

  it('NIGHT-4am: the relay refusing for too many requests is 429 rate_limited with Retry-After (was 502), plain, streamed and in the SDK', async () => {
    const { setRelayBusyWait, RELAY_BUSY_WAIT_MS } = await import('../../attest/src/client.ts');
    const was = RELAY_BUSY_WAIT_MS; setRelayBusyWait(0);
    try {
      let refused = 0;
      const busy: typeof fetch = (async (u: any, o?: any) => String(u).endsWith('/relay') ? (refused++, new Response(JSON.stringify({ error: 'slow down' }), { status: 429 })) : f(u, o)) as any;
      const h = agentHandler({ api: API, fetchImpl: busy });
      const models: any = await (await h(new Request('http://127.0.0.1/v1/models'))).json();
      const ask = { model: models.data[0].id, messages: [{ role: 'user', content: 'hi' }] };
      const r = await post(h, ask);
      const rb: any = await r.json(); expect(r.status, JSON.stringify(rb)).toBe(429);
      expect(r.headers.get('retry-after')).toBe('60');
      expect(rb.error).toEqual({ message: 'Too many requests from this connection right now. Wait a minute, then try again.', type: 'r0_error', code: 'rate_limited' });
      expect(refused).toBe(2); // the relay client's one retry, then the answer
      const s = await (await post(h, { ...ask, stream: true })).text();
      expect(s).toContain('"code":"rate_limited"');
      const { R0, R0Error } = await import('../src/client.ts');
      const r0 = new R0({ free: true, api: API, fetchImpl: busy });
      const e: any = await r0.chat.completions.create(ask).catch((x) => x);
      expect(e).toBeInstanceOf(R0Error); expect(e.code, e.message).toBe('rate_limited'); expect(e.status).toBe(429);
      const e2: any = await (async () => { for await (const _ of await r0.chat.completions.create({ ...ask, stream: true })) { /* none */ } })().catch((x) => x);
      expect(e2.code).toBe('rate_limited'); expect(e2.status).toBe(429);
    } finally { setRelayBusyWait(was); }
  });

  it('NIGHT-4g: a chat with a model r0 does not list is 404 model_not_found (OpenAI clients do not retry it), plain and streamed', async () => {
    const h = agentHandler({ api: API, fetchImpl: f });
    const r = await post(h, { model: 'openai/gpt-4o-my-secret', messages: [{ role: 'user', content: 'hi' }] });
    const t = await r.text();
    expect(r.status).toBe(404);
    expect(JSON.parse(t).error).toMatchObject({ type: 'invalid_request_error', code: 'model_not_found' });
    expect(t).toMatch(/See GET \/v1\/models/); expect(t).not.toContain('my-secret');
    const s = await (await post(h, { model: 'openai/gpt-4o-my-secret', messages: [{ role: 'user', content: 'hi' }], stream: true })).text();
    expect(s).toContain('"code":"model_not_found"'); expect(s).not.toContain('my-secret'); expect(s.trim().endsWith('data: [DONE]')).toBe(true);
  });

  it('SA-apiedges: GET /v1/models/{model} returns the listed model (raw slash or %2F), refuses others without repeating them', async () => {
    const h = agentHandler({ api: API, fetchImpl: f });
    const list: any = await (await h(new Request('http://127.0.0.1/v1/models'))).json();
    const id: string = list.data[0].id;
    for (const p of ['/v1/models/' + id, '/v1/models/' + encodeURIComponent(id), '/models/' + id]) {
      const r = await h(new Request('http://127.0.0.1' + p));
      expect(r.status).toBe(200); expect((await r.json()).id).toBe(id);
    }
    for (const p of ['/v1/models/anthropic/my-secret', '/v1/models/%E0%A4%A']) {
      const r = await h(new Request('http://127.0.0.1' + p)); const t = await r.text();
      expect(r.status).toBe(404); expect(JSON.parse(t).error.code).toBe('model_not_found'); expect(t).not.toContain('secret');
    }
  });

  it('answers a conversation end-to-end encrypted, paid by an x402 credit pack (Base Sepolia), with a receipt that verifies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-pool-'));
    const pool = new TokenPool(path.join(dir, 'credits.json'), fs);
    const bought: number[] = [];
    const h = agentHandler({ api: API, fetchImpl: f, tokens: x402Credits({ api: API, fetchImpl: f, privateKey: key, pool, onBuy: (n) => bought.push(n) }) });
    const r = await post(h, { model: '', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'developer', content: 'Be kind.' }, { role: 'user', content: 'Say hello' }] });
    expect(r.status).toBe(200);
    const j: any = await r.json();
    expect(j.object).toBe('chat.completion');
    expect(j.choices[0].message.role).toBe('assistant');
    expect(j.choices[0].message.content.length).toBeGreaterThan(0);
    expect(j.choices[0].finish_reason).toBe('stop');
    expect(j.r0.verification.state).toBeTypeOf('string');
    const checks = await verifyReceiptLocal(j.r0.receipt, signer, pq);
    expect(checks.filter((c) => c.status === 'fail')).toEqual([]);
    expect(r.headers.get('x-r0-receipt-hash')).toBe(j.r0.receipt.receiptHash);
    expect(r.headers.get('x-r0-verification')).toBe(j.r0.verification.state); // NIGHT-4ak: for clients that drop the r0 field
    // One pack bought with x402 on Base Sepolia, signed by the agent's key; the rest stays in the 0600 pool file.
    expect(bought).toEqual([100]);
    expect(fac.calls.map((c) => c[0])).toEqual(['verify', 'settle']);
    const pay: any = decodePaymentSignatureHeader(payHeaders[0]);
    expect(pay.accepted.network).toBe('eip155:84532');
    const { privateKeyToAccount } = await import('viem/accounts');
    expect(pay.payload.authorization.from.toLowerCase()).toBe(privateKeyToAccount(key).address.toLowerCase());
    expect(pool.left()).toBeGreaterThan(90);
    expect(pool.left()).toBeLessThan(100);
    const st = fs.statSync(path.join(dir, 'credits.json'));
    expect(st.mode & 0o777).toBe(0o600);
    expect(new TokenPool(path.join(dir, 'credits.json'), fs).left()).toBe(pool.left());
    // A second call spends from the pool; no second purchase.
    expect((await post(h, { messages: [{ role: 'user', content: 'again' }] })).status).toBe(200);
    expect(bought).toEqual([100]);
  });

  it('streams OpenAI chunks; the last chunk carries the receipt, then [DONE]', async () => {
    const h = agentHandler({ api: API, fetchImpl: f }); // free tier, for trying it out
    const r = await post(h, { stream: true, messages: [{ role: 'user', content: [{ type: 'text', text: 'Stream please' }] }] });
    expect(r.headers.get('content-type')).toBe('text/event-stream');
    const lines = (await r.text()).split('\n\n').filter(Boolean).map((l) => l.replace(/^data: /, ''));
    expect(lines.at(-1)).toBe('[DONE]');
    const chunks = lines.slice(0, -1).map((l) => JSON.parse(l));
    expect(chunks[0].choices[0].delta.role).toBe('assistant');
    const text = chunks.map((c) => c.choices?.[0]?.delta?.content ?? '').join('');
    expect(text.length).toBeGreaterThan(0);
    const last = chunks.at(-1);
    expect(last.choices[0].finish_reason).toBe('stop');
    expect(last.r0.receipt.core.kind).toBe('r0-answer-receipt');
  });

  it('OC1: hands each receipt to onReceipt (r0 endpoint keeps them on the computer), streamed or not', async () => {
    const kept: { r: any; m: string }[] = [];
    const h = agentHandler({ api: API, fetchImpl: f, onReceipt: (r, m) => kept.push({ r, m }) });
    expect((await post(h, { messages: [{ role: 'user', content: 'one' }] })).status).toBe(200);
    await (await post(h, { stream: true, messages: [{ role: 'user', content: 'two' }] })).text();
    expect(kept.length).toBe(2);
    expect(kept.every((k) => k.r.core.kind === 'r0-answer-receipt' && typeof k.m === 'string' && k.m)).toBe(true);
  });

  it('refuses bad input before anything is sent, and needs the bearer token when one is set', async () => {
    const h = agentHandler({ api: API, fetchImpl: f, token: 's3cret' });
    expect((await post(h, { messages: [{ role: 'user', content: 'x' }] })).status).toBe(401);
    const auth = { authorization: 'Bearer s3cret' };
    const remote = await post(h, { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }] }, auth);
    expect(remote.status).toBe(400);
    expect((await remote.json() as any).error.message).toMatch(/remote image/);
    expect((await post(h, { messages: [{ role: 'user', content: 'x' }], tools: [{}] }, auth)).status).toBe(400);
    expect((await post(h, { messages: [] }, auth)).status).toBe(400);
    expect((await post(h, { messages: [{ role: 'tool', content: 'x' }] }, auth)).status).toBe(400);
    expect((await h(new Request('http://127.0.0.1/v1/embeddings', { method: 'POST', headers: auth, body: '{}' }))).status).toBe(404);
  });

  it('listens on this machine only', async () => {
    await expect(serve({ api: API, fetchImpl: f, port: 0, host: '0.0.0.0' })).rejects.toThrow(/this machine only/);
    const s = await serve({ api: API, fetchImpl: f, port: 0 });
    const port = (s.address() as any).port;
    const j: any = await (await fetch(`http://127.0.0.1:${port}/v1/models`)).json();
    expect(j.object).toBe('list');
    s.close();
  });

  it('U-refund-cli: a failed call costs nothing: released credits stay in the pool, unknown ones are asked about, also after a restart', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-back-')), 'credits.json');
    let net = 'ok';
    const g = (async (u: any, i?: any) => {
      if (net !== 'ok' && String(u).endsWith('/relay') && paid) { paid = false; if (net === 'lost') await (await f(u, i)).arrayBuffer(); throw new TypeError('fetch failed'); }
      return f(u, i);
    }) as typeof fetch;
    let paid = false; // the next relay request after the tokens were taken is the paid one
    const make = () => { const pool = new TokenPool(file, fs); const src = x402Credits({ api: API, fetchImpl: g, privateKey: key, pool });
      return { pool, h: agentHandler({ api: API, fetchImpl: g, tokens: { ...src, take: async (n) => { const t = await src.take(n); paid = true; return t; } } }) }; };
    const ask = { messages: [{ role: 'user', content: 'hi' }] };
    let { pool, h } = make();
    expect((await post(h, ask)).status).toBe(200);
    const left = pool.left(); expect(left).toBeGreaterThan(0);
    paid = false; net = 'down'; expect((await post(h, ask)).status).toBe(502); // never arrived
    expect(pool.left()).toBeLessThan(left); expect(pool.doubt).toHaveLength(1);
    net = 'ok'; paid = false;
    ({ pool, h } = make());
    expect(await pool.settleDoubt({ api: API, fetchImpl: g })).toBe(0); // too soon
    expect(await pool.settleDoubt({ api: API, fetchImpl: g }, 0)).toBeGreaterThan(0);
    expect(pool.left()).toBe(left); expect(pool.doubt).toEqual([]);
    paid = false; net = 'lost'; expect((await post(h, ask)).status).toBe(502); // arrived, answer lost: spent
    net = 'ok'; paid = false;
    expect(await pool.settleDoubt({ api: API, fetchImpl: g }, 0)).toBe(0);
    expect(pool.left()).toBeLessThan(left); expect(pool.doubt).toEqual([]);
    const now = pool.left();
    pool.failed(pool.take(2)!, { status: 502 }); expect(pool.left()).toBe(now); // released by the gateway
    pool.failed(pool.take(2)!, { status: 502, started: true }); expect(pool.left()).toBe(now - 2); // an answer had started
  });

  it('U-refund-cli: a purchase whose answer was lost is finished by the next call: one payment, one pack', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-buy-')), 'credits.json');
    let lose = true; const settles = () => fac.calls.filter((x) => x[0] === 'settle').length, before = settles();
    const g = (async (u: any, i?: any) => { const n = payHeaders.length, r = await f(u, i); if (!lose || !String(u).endsWith('/relay')) return r; const all = await r.arrayBuffer(); if (payHeaders.length > n) { lose = false; throw new TypeError('fetch failed'); } return new Response(all, r); }) as typeof fetch;
    const src = () => { const pool = new TokenPool(file, fs); return { pool, s: x402Credits({ api: API, fetchImpl: g, privateKey: key, pool }) }; };
    const a = src();
    await expect(a.s.take(1)).rejects.toThrow(/not confirmed yet/);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const b = src(); // restarted
    expect(await b.s.take(1)).toHaveLength(1);
    expect(settles() - before).toBe(1); expect(b.pool.left()).toBe(99); expect(b.pool.buying).toEqual([]);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).not.toHaveProperty('buying');
  });
});

const TOOL = { type: 'function', function: { name: 'find_order', description: 'Looks up an order', parameters: { type: 'object', properties: { q: { type: 'string' } } } } };
describe('U-devapi: settings, thinking, web pages', () => {
  const h = () => agentHandler({ api: API, fetchImpl: f });
  const ask = [{ role: 'user', content: 'Say hello' }];
  const events = async (r: Response) => (await r.text()).split('\n\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));

  it('passes sampling settings to the model inside the sealed body, and nothing it was not given', async () => {
    const how = { temperature: 0, top_p: 0.5, presence_penalty: -1, frequency_penalty: 1, seed: 7, stop: ['END'] };
    expect((await post(h(), { messages: ask, ...how, user: 'x', store: false })).status).toBe(200);
    expect(opened.at(-1)).toMatchObject(how); expect(opened.at(-1)).not.toHaveProperty('user');
    await post(h(), { messages: ask, temperature: null, tools: [], response_format: { type: 'text' } });
    for (const k of Object.keys(how)) expect(opened.at(-1)).not.toHaveProperty(k);
  });
  it('reasoning_effort goes only to models that list a thinking level (U-r0guide-2)', async () => {
    // The mock model lists none, so the wish is ignored rather than sent to a model that may refuse it.
    expect((await post(h(), { messages: ask, reasoning_effort: 'none' })).status).toBe(200);
    expect(opened.at(-1)).not.toHaveProperty('reasoning_effort');
  });
  it('refuses settings it cannot keep, before anything is sent', async () => {
    const n = opened.length;
    for (const [b, why] of [[{ temperature: 3 }, /temperature/], [{ top_p: '1' }, /top_p/], [{ seed: 1.5 }, /seed/], [{ stop: ['a', 'b', 'c', 'd', 'e'] }, /stop/], [{ stop: '' }, /stop/],
      [{ response_format: { type: 'xml' } }, /response_format/], [{ response_format: { type: 'json_schema' } }, /response_format/], [{ logprobs: true }, /logprobs/],
      [{ reasoning_effort: 'high' }, /reasoning_effort/], [{ reasoning_effort: 0 }, /reasoning_effort/], [{ tools: [{}] }, /tools\[0\] needs type "function"/], [{ tools: [TOOL, TOOL] }, /two tools/], [{ tools: [TOOL], tool_choice: { type: 'function', function: { name: 'other' } } }, /tool_choice/], [{ tool_choice: 'required' }, /needs tools/], [{ functions: [{}] }, /old form/]] as const) {
      const r = await post(h(), { messages: ask, ...b }), j: any = await r.json();
      expect(r.status).toBe(400); expect(j.error.message).toMatch(why);
    }
    expect(opened.length).toBe(n);
  });
  it('streams the thinking of a model apart from its answer, and the usage when asked', async () => {
    const ev = await events(await post(h(), { messages: [{ role: 'user', content: '#reasoning hello' }], stream: true, stream_options: { include_usage: true } }));
    expect(ev[0].choices[0].delta.role).toBe('assistant');
    expect(ev.map((e) => e.choices[0]?.delta.reasoning_content ?? '').join('')).toMatch(/step by step/);
    expect(ev.map((e) => e.choices[0]?.delta.content ?? '').join('')).not.toMatch(/step by step/);
    expect(ev.at(-1).choices).toEqual([]); expect(ev.at(-1).usage.total_tokens).toBeGreaterThan(0);
    expect((await events(await post(h(), { messages: ask, stream: true }))).at(-1).r0.receipt).toBeTruthy();
  });
  it('buys a pack without asking for the price list directly, which would show who is about to pay', async () => {
    direct.length = 0;
    const pool = new TokenPool(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0agent-pl-')), 'c.json'), fs);
    expect((await x402Credits({ api: API, fetchImpl: f, privateKey: key, pool }).take(1)).length).toBe(1);
    expect([...new Set(direct.map((u) => new URL(u).pathname))].sort()).toEqual(['/api/config', '/api/relay']);
  });
  it('the local endpoint answers programs, not websites', async () => {
    const s = await serve({ api: API, fetchImpl: f, port: 0 }), port = (s.address() as any).port, n = opened.length;
    const locked = await serve({ api: API, fetchImpl: f, port: 0, token: 'secret' });
    const http = await import('node:http');
    const status = (p: number, headers: Record<string, string>) => new Promise<number>((ok) => { http.request({ host: '127.0.0.1', port: p, path: '/v1/chat/completions', method: 'POST', headers }, (r) => { r.resume(); r.on('end', () => ok(r.statusCode!)); }).end(JSON.stringify({ messages: ask })); });
    try {
      expect(await status(port, { origin: 'https://shop.example', 'content-type': 'text/plain' })).toBe(403);
      expect(await status(port, { origin: 'null' })).toBe(403);
      expect(await status(port, { 'sec-fetch-site': 'cross-site' })).toBe(403);
      expect(await status(port, { host: `evil.example:${port}` })).toBe(403); // a name that was pointed at this machine
      expect(opened.length).toBe(n);
      expect(await status(port, {})).toBe(200);
      expect(await status(port, { host: `localhost:${port}`, origin: 'http://localhost:3000' })).toBe(200);
      expect(await status((locked.address() as any).port, { host: 'host.docker.internal', authorization: 'Bearer secret' })).toBe(200);
    } finally { s.close(); locked.close(); }
  });
  it('NIGHT-51d: a stop lets answers finish, then ends the ones still open with a sentence instead of a cut connection', async () => {
    const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
    let delay = 0;
    const slow = (async (u: any, i?: any) => { if (String(u).endsWith('/relay')) await wait(delay); return f(u, i); }) as typeof fetch;
    const ask = (port: number, stream: boolean) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stream }) });
    // an answer that ends within the grace is not touched
    const a = await serve({ api: API, fetchImpl: slow, port: 0 }), pa = (a.address() as any).port;
    delay = 300;
    const whole = ask(pa, true).then((r) => r.text());
    await wait(100);
    expect(a.inProgress()).toBe(1);
    expect(await a.drain(5_000)).toBe(0);
    const w = await whole;
    expect(w).not.toContain('server_stopping'); expect(w).toMatch(/"finish_reason":"stop"[\s\S]*data: \[DONE\]/);
    // answers still open after the grace: a stream gets an error event and [DONE], a plain request a 503, both in words
    const b = await serve({ api: API, fetchImpl: slow, port: 0 }), pb = (b.address() as any).port;
    delay = 3_000;
    const st = ask(pb, true).then((r) => r.text()), plain = ask(pb, false).then(async (r) => ({ status: r.status, j: await r.json() as any }));
    await wait(150);
    expect(b.inProgress()).toBe(2);
    expect(await b.drain(100)).toBe(2);
    const t = await st;
    expect(t).toContain('"code":"server_stopping"'); expect(t).toContain('r0 serve was stopped on this computer before this answer ended'); expect(t.endsWith('data: [DONE]\n\n')).toBe(true);
    const p = await plain;
    expect(p.status).toBe(503); expect(p.j.error.code).toBe('server_stopping');
    await expect(fetch(`http://127.0.0.1:${pb}/v1/models`)).rejects.toThrow(); // it takes no new requests
  });
});

describe('U-tools: tool calls and JSON answers', () => {
  const h = () => agentHandler({ api: API, fetchImpl: f });
  const user = { role: 'user', content: 'Where is order 7?' };
  const good = async (r: any) => { expect((await verifyReceiptLocal(r, signer, pq)).filter((c) => c.status === 'fail')).toEqual([]); return r.content; };

  it('returns the call, takes the result back, and the receipts cover tools, call and result', async () => {
    const a: any = await (await post(h(), { messages: [user], tools: [TOOL], tool_choice: 'auto', parallel_tool_calls: false })).json();
    expect(opened.at(-1)).toMatchObject({ tools: [TOOL], tool_choice: 'auto', parallel_tool_calls: false });
    const m = a.choices[0].message;
    expect(a.choices[0].finish_reason).toBe('tool_calls'); expect(m.content).toBeNull();
    expect(m.tool_calls).toEqual([{ id: 'call_demo1', type: 'function', function: { name: 'find_order', arguments: '{"q":"Where is order 7?"}' } }]);
    const c1 = await good(a.r0.receipt);
    expect(c1.messages[0].content).toContain('[tools]'); expect(c1.messages[0].content).toContain('Looks up an order'); expect(c1.answer).toMatch(/^\[tool calls\] .*find_order/);

    const b: any = await (await post(h(), { messages: [user, m, { role: 'tool', tool_call_id: 'call_demo1', content: 'Shipped on Monday' }], tools: [TOOL] })).json();
    expect(opened.at(-1).messages.slice(-2)).toEqual([{ role: 'assistant', content: '', tool_calls: m.tool_calls }, { role: 'tool', tool_call_id: 'call_demo1', content: 'Shipped on Monday' }]);
    expect(b.choices[0]).toMatchObject({ finish_reason: 'stop', message: { content: 'The tool said: Shipped on Monday' } });
    expect((await good(b.r0.receipt)).messages.map((x: any) => x.content).join('\n')).toContain('[tool result call_demo1] Shipped on Monday');
  });
  it('streams a call in pieces that fit together', async () => {
    const r = await post(h(), { messages: [user], tools: [TOOL], stream: true });
    const ev = (await r.text()).split('\n\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
    const d = ev.flatMap((e) => e.choices[0].delta.tool_calls ?? []);
    expect(d[0]).toMatchObject({ index: 0, id: 'call_demo1', type: 'function', function: { name: 'find_order' } });
    expect(d.slice(1).every((x) => x.id === undefined && x.function.name === undefined)).toBe(true);
    expect(JSON.parse(d.map((x) => x.function.arguments).join(''))).toEqual({ q: 'Where is order 7?' });
    expect(ev.at(-1).choices[0].finish_reason).toBe('tool_calls');
  });
  it('refuses broken tool messages', async () => {
    const n = opened.length;
    for (const m of [{ role: 'tool', content: 'x' }, { role: 'tool', tool_call_id: 'a' }, { role: 'assistant', tool_calls: [{ id: 'a' }] }, { role: 'assistant', tool_calls: 'x' }]) expect((await post(h(), { messages: [user, m] })).status).toBe(400);
    expect(opened.length).toBe(n);
  });
  it('asks for JSON inside the sealed body and says whether JSON came', async () => {
    const ask = async (content: string, o: any = {}) => (await (await post(h(), { messages: [{ role: 'user', content }], ...o })).json() as any);
    const response_format = { type: 'json_object' };
    const j = await ask('JSON please', { response_format });
    expect(opened.at(-1).response_format).toEqual(response_format); expect(j.r0.valid_json).toBe(true); expect(JSON.parse(j.choices[0].message.content)).toEqual({ demo: true });
    expect((await ask('#notjson', { response_format })).r0.valid_json).toBe(false);
    expect((await ask('hello')).r0).not.toHaveProperty('valid_json');
    const s = { type: 'json_schema', json_schema: { name: 'x', schema: { type: 'object' } } };
    await ask('hello', { response_format: s }); expect(opened.at(-1).response_format).toEqual(s);
  });
});

describe('NIGHT-4e: free tier used up on the command line', () => {
  const usedUp = (base: typeof fetch) => ((u: any, i: any) => String(u).endsWith('/credits/free')
    ? Promise.resolve(Response.json({ error: "Today's free credits are used up. They reset at 00:00 UTC. You can also use a code or buy credits." }, { status: 429 }))
    : base(u, i)) as typeof fetch;

  it('r0 serve --free says how to go on (R0_CODE or --key-file), streamed or not', async () => {
    const h = agentHandler({ api: API, fetchImpl: usedUp(f), freeHint: 'agent-api.html#start-it' });
    const r = await post(h, { messages: [{ role: 'user', content: 'hi' }] });
    expect(r.status).toBe(429);
    const e0 = ((await r.json()) as any).error, m: string = e0.message;
    expect(e0.code).toBe('free_credits_used_up'); // NIGHT-4ae: a program can tell it from other refusals
    expect(m).toMatch(/^Today's free credits are used up/);
    expect(m).toContain('R0_CODE');
    expect(m).toContain('--key-file FILE');
    expect(m).toContain('https://docs.r0.computer/agent-api.html#start-it');
    const s = await (await post(h, { stream: true, messages: [{ role: 'user', content: 'hi' }] })).text();
    expect(s).toContain('R0_CODE');
    expect(JSON.parse(s.split('\n\n')[0].slice(6)).error.code).toBe('free_credits_used_up');
  });

  it('NIGHT-4ae: free for everyone used up has the same code; other 429s have none', async () => {
    const say = (msg: string, status = 429) => ((u: any, i: any) => String(u).endsWith('/credits/free') ? Promise.resolve(Response.json({ error: msg }, { status })) : f(u, i)) as typeof fetch;
    const all = await (await post(agentHandler({ api: API, fetchImpl: say("Today's free credits for everyone are used up. They reset at 00:00 UTC. You can also use a code or buy credits.") }), { messages: [{ role: 'user', content: 'hi' }] })).json() as any;
    expect(all.error).toMatchObject({ type: 'r0_error', code: 'free_credits_used_up' });
    expect(all.error.message).toMatch(/for everyone are used up/);
    const busy = await post(agentHandler({ api: API, fetchImpl: say('busy', 503) }), { messages: [{ role: 'user', content: 'hi' }] });
    expect(((await busy.json()) as any).error.code).toBeUndefined();
  });

  it('no hint with paid credits, for other errors, or without freeHint (the SDK adds its own)', async () => {
    expect(freeUsedUp("Today's free credits are used up.", false, 'x')).toBe("Today's free credits are used up.");
    expect(freeUsedUp('some other failure', true, 'x')).toBe('some other failure');
    const m: string = ((await (await post(agentHandler({ api: API, fetchImpl: usedUp(f) }), { messages: [{ role: 'user', content: 'hi' }] })).json()) as any).error.message;
    expect(m).toMatch(/^Today's free credits are used up/);
    expect(m).not.toContain('R0_CODE');
  });
});
