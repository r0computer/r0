// The command line, SDK and agent API answer from every provider the app uses: NEAR E2EE, EHBP and Chutes e2e v1.
// The EHBP provider is r0's simulator; the Chutes provider is a stand-in instance with the published test key. Only the
// hardware check of the stand-in instance is replaced (its quote is not real); the sealed path is the real code.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ml_kem768 } from '@r0computer/post-quantum/ml-kem.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';

const check = vi.hoisted(() => ({ calls: 0, state: 'degraded' as string }));
vi.mock('../../attest/src/near.ts', async (orig) => ({ ...(await orig<any>()), verifyNearReport: async (data: any, o: any) => {
  check.calls++;
  return { state: check.state, provider: 'chutes', model: o.model, nonce: o.nonce, verifiedAt: new Date().toISOString(), summary: '', checks: [{ id: 'binding', label: 'key', status: check.state === 'failed' ? 'fail' : 'pass', by: 'your device' }],
    identity: { measurement: 'm', e2eeKey: data.instance?.e2e_pubkey, instanceId: data.instance?.instance_id } };
} }));

import { chat, sendable, verifyEnclave } from '../src/sdk.ts';
import { agentHandler } from '../src/agent.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { MockEhbpUpstream, MOCK_B_MODELS } from '../../gateway/src/upstream/mockEhbp.ts';
import { MultiUpstream } from '../../gateway/src/upstream/multi.ts';
import { ChutesUpstream } from '../../gateway/src/upstream/chutes.ts';
import { EvidenceDesk } from '../../gateway/src/upstream/evidenceDesk.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey } from '../../gateway/src/ohttpLayer.ts';
import { KeyRing } from '../../gateway/src/keyRing.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { openChutesRequest, deriveKey, LABEL } from '../../attest/src/chutesE2e.ts';
import { randomBytes, bytesToHex, hexToBytes, enc } from '../../attest/src/bytes.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { SPENT_TEXT } from '../src/sdk.ts';

const V = JSON.parse(readFileSync(new URL('../../attest/test/fixtures/chutes/chutes-e2e-v1-vectors.json', import.meta.url), 'utf8')).v1;
const API = 'http://gw/api', CH = 'chutes/Qwen/Qwen4-35B-A3B-TEE';
const CHUTE = 'f4b3e1af-1a2d-5791-b824-9e2432cb6d3e', INST = '11111111-2222-4333-8444-555555555555';
const SECRET = 'my passport number is X1234567';
const b64e = (b: Uint8Array) => btoa(String.fromCharCode(...b)), b64d = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const logs: string[] = [], opened: any[] = [];
let f: typeof fetch, demo: typeof fetch, up: ChutesUpstream, freeClaims = 0, issuerRef: CreditIssuer;

beforeAll(async () => {
  setLogSink((l) => logs.push(l));
  let tok = 0;
  const provider = (async (u: any, init?: any) => {
    const url = String(u);
    if (url.endsWith('/v1/models')) return Response.json({ data: [{ id: 'Qwen/Qwen4-35B-A3B-TEE', chute_id: CHUTE, confidential_compute: true, hugging_face_id: 'Qwen/Qwen4-35B-A3B', pricing: { prompt: 0.036, completion: 0.22 }, context_length: 32768, max_output_length: 4096, input_modalities: ['text'] }] });
    if (url.endsWith('/image_digests')) return Response.json({ items: [] });
    if (url.includes('/e2e/instances/')) return Response.json({ instances: [{ instance_id: INST, e2e_pubkey: V.instance_pk, config_id: 'cfg', version: 'v', nonces: Array.from({ length: 3 }, () => 'tok' + (tok++) + 'abcdefgh') }], nonce_expires_in: 60 });
    if (url.includes('/evidence')) return Response.json({ evidence: [{ instance_id: INST, quote: 'AA==', workload: null }] });
    if (url.endsWith('/e2e/invoke')) {
      const req = await openChutesRequest(new Uint8Array(init.body), hexToBytes(V.instance_sk)); opened.push(req);
      const { cipherText, sharedSecret } = ml_kem768.encapsulate(b64d(req.e2e_response_pk));
      const key = deriveKey(sharedSecret, cipherText, LABEL.stream);
      let n = 0;
      const seal = (t: string) => { const nonce = new Uint8Array(12); nonce[0] = ++n; return `data: {"e2e":"${b64e(new Uint8Array([...nonce, ...chacha20poly1305(key, nonce).encrypt(enc.encode(t))]))}"}\n\n`; };
      return new Response(`data: {"e2e_init":"${b64e(cipherText)}"}\n\n` + seal('data: {"choices":[{"index":0,"delta":{"content":"sealed "},"finish_reason":null}]}\n\n') + seal('data: {"choices":[{"index":0,"delta":{"content":"answer"},"finish_reason":"stop"}],"usage":{"total_tokens":9}}\n\n') + seal('data: [DONE]\n\n'), { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  up = new ChutesUpstream('cpk_test', async () => ({ state: 'degraded', checks: [{ id: 'fresh', status: 'pass' }, { id: 'binding', status: 'pass' }, { id: 'gpu', status: 'pass' }] }) as any, provider, Date.now, new EvidenceDesk({ windowMs: 0, gatherMs: 0 }));
  await up.refresh();
  const tmp = (n: string) => mkdtempSync(path.join(os.tmpdir(), n));
  const book = new ReceiptBook(tmp('r0prov-book-'), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  const issuer = await CreditIssuer.create(); issuerRef = issuer;
  const keylog = new KeyLog(path.join(tmp('r0prov-kl-'), 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  const keyRing = await KeyRing.open(path.join(tmp('r0prov-ring-'), 'k.json'), { onNew: (k) => keylog.add('ohttp-key', bytesToHex(k.config)) });
  keylog.add('credit-issuer-key', issuer.publicKeyB64); keylog.add('receipt-signer', book.signer); keylog.add('receipt-pq-key', book.pqKeyId);
  // Two gateways: with a live provider the gateway leaves simulated ones out.
  const gateway = async (ups: ConstructorParameters<typeof MultiUpstream>[0]) => {
    const app = createApp({ upstream: new MultiUpstream(ups), issuer, gatewayKey: await loadOrCreateGatewayKey(), keyRing, freeCreditsPerDay: 100, relayLimitPerMin: 1000, maxBody: 1_500_000, extraRoutes: { ...book.routes(), ...keylog.routes() }, publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId }) } as any);
    return inProcessFetch(app.handle, 'cli-providers');
  };
  demo = await gateway([{ id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) }, { id: 'tinfoil', name: 'Tinfoil', up: new MockEhbpUpstream(0) }]);
  const inner = await gateway([{ id: 'chutes', name: 'Chutes', up }]);
  f = (async (u: any, i?: any) => { if (String(u).endsWith('/credits/free')) freeClaims++; return inner(u, i); }) as typeof fetch;
});

describe('command line and SDK: every provider the app uses', () => {
  it('EHBP provider: sealed to the attested key, answered, with a receipt', async () => {
    const r = await chat({ api: API, fetchImpl: demo, model: MOCK_B_MODELS[0].id, question: SECRET });
    expect(r.sent).toBe(true);
    if (!r.sent) return;
    expect(r.answer).toMatch(/simulated provider B/);
    expect(r.receipt).toBeTruthy();
  });
  it('Chutes: sealed to the checked instance, which reads the question; r0 logs none of it; receipt signed', async () => {
    const r = await chat({ api: API, fetchImpl: f, model: CH, question: SECRET });
    expect(r.sent && r.answer).toBe('sealed answer');
    expect(r.sent && r.receipt).toBeTruthy();
    expect(opened.at(-1).messages.at(-1)).toEqual({ role: 'user', content: SECRET });
    expect(opened.at(-1).model).toBe('Qwen/Qwen4-35B-A3B-TEE');
    expect(logs.join('\n')).not.toMatch(/passport|X1234567/);
  });
  it('U-r0guide-2: no thinking level is sent to Chutes (slower there), as in the app', async () => {
    const r = await chat({ api: API, fetchImpl: f, model: CH, question: 'hi', effort: 'none' });
    expect(r.sent && r.answer).toBe('sealed answer');
    expect(opened.at(-1)).not.toHaveProperty('reasoning_effort');
  });
  it('Chutes: when the checked instance is gone, checks again and sends once more with the same credits', async () => {
    const real = up.chat.bind(up); let n = 0; const before = check.calls, claims = freeClaims, sent = opened.length;
    up.chat = (async (...a: Parameters<typeof real>) => n++ === 0 ? { status: 410, contentType: 'application/json', stream: (async function* () { yield enc.encode(JSON.stringify({ error: 'gone', code: 'chutes-instance-gone' })); })() } : real(...a)) as any;
    try {
      const r = await chat({ api: API, fetchImpl: f, model: CH, question: 'hi' });
      expect(r.sent && r.answer).toBe('sealed answer');
      expect([check.calls - before, freeClaims - claims, opened.length - sent, n]).toEqual([2, 1, 1, 2]);
      n = -99; up.chat = (async () => ({ status: 410, contentType: 'application/json', stream: (async function* () { n++; yield enc.encode(JSON.stringify({ error: 'gone', code: 'chutes-instance-gone' })); })() })) as any;
      await expect(chat({ api: API, fetchImpl: f, model: CH, question: 'hi' })).rejects.toThrow(/gone/); // one retry only
      expect(n).toBe(-97);
    } finally { up.chat = real as any; }
  });
  it('NIGHT-4a: a credit used before is set aside and the request goes again with the next ones; three in a row stop plainly', async () => {
    const buy = async (n: number) => { const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(issuerRef.publicKeyBytes))); const r = await issuerRef.issue(pend.map((x) => x.request)); return Promise.all(pend.map((x, i) => x.finalize(r[i]))); };
    const [used, ...good] = await buy(4);
    expect((await issuerRef.redeem([used])).ok).toBe(true); // spent elsewhere (a copy of the credits file)
    const list = [used, ...good], given: string[][] = [], doubt: string[][] = [];
    const r = await chat({ api: API, fetchImpl: demo, model: MOCK_B_MODELS[0].id, question: 'hi', tokens: async (n) => { const t = list.splice(0, n); given.push(t); return t; }, onUnanswered: (t) => doubt.push(t) });
    expect(r.sent && r.answer).toMatch(/simulated provider B/);
    expect(given.map((g) => g.length)).toEqual([1, 1]);
    expect(doubt).toEqual([[used]]);
    // Only used credits: two more tries, then a plain sentence (nothing reached the model: the gateway checks first).
    const spent = await buy(3); for (const t of spent) expect((await issuerRef.redeem([t])).ok).toBe(true);
    const doubt2: string[][] = [];
    await expect(chat({ api: API, fetchImpl: demo, model: MOCK_B_MODELS[0].id, question: 'hi', tokens: async (n) => spent.splice(0, n), onUnanswered: (t) => doubt2.push(t) })).rejects.toThrow(SPENT_TEXT);
    expect(doubt2.length).toBe(3);
    // Another refusal keeps its words and is not retried.
    const bad = await buy(1);
    const tries: number[] = [];
    await expect(chat({ api: API, fetchImpl: demo, model: MOCK_B_MODELS[0].id, question: 'hi', tokens: async (n) => { tries.push(n); return ['x' + bad[0].slice(1)]; } })).rejects.toThrow(/token/);
    expect(tries.length).toBe(1);
  });
  it('a check that fails on the second instance sends nothing to it', async () => {
    const real = up.chat.bind(up), sent = opened.length;
    up.chat = (async () => { check.state = 'failed'; return { status: 410, contentType: 'application/json', stream: (async function* () { yield enc.encode(JSON.stringify({ error: 'gone', code: 'chutes-instance-gone' })); })() }; }) as any;
    try {
      const r = await chat({ api: API, fetchImpl: f, model: CH, question: 'hi' });
      expect(r.sent).toBe(false);
      expect(r.checks.some((c) => c.status === 'fail')).toBe(true);
      expect(opened.length).toBe(sent);
    } finally { up.chat = real as any; check.state = 'degraded'; }
  });
  it('P6j: waits as the gateway says when the provider limits reports, then answers; other refusals keep their words', async () => {
    const real = up.report.bind(up); const asked: any[] = [];
    const no = (o: object, status = 503) => ({ status, contentType: 'application/json', body: enc.encode(JSON.stringify(o)) });
    up.report = (async (m: string, n: string, o: any) => { asked.push([n, o]); return asked.length === 1 ? no({ error: 'limited', retryAfter: 1 }) : real(m, n, o); }) as any;
    try {
      const r = await chat({ api: API, fetchImpl: f, model: CH, question: 'hi' });
      expect(r.sent && r.answer).toBe('sealed answer');
      expect(asked).toEqual([[asked[0][0], { batch: true }], [asked[0][0], { batch: true }]]);
      up.report = (async () => no({ error: 'no instance of this model is available right now' })) as any;
      await expect(chat({ api: API, fetchImpl: f, model: CH, question: 'hi' })).rejects.toThrow('no instance of this model is available right now');
    } finally { up.report = real as any; }
  });
  it('the agent API lists every sendable model and answers from Chutes; an unknown encryption is left out and refused', async () => {
    const h = agentHandler({ api: API, fetchImpl: f });
    const ids = async (h: (r: Request) => Promise<Response>) => (await (await h(new Request('http://127.0.0.1/v1/models'))).json() as any).data.map((m: any) => m.id);
    expect(await ids(h)).toEqual([CH]);
    expect(await ids(agentHandler({ api: API, fetchImpl: demo }))).toContain(MOCK_B_MODELS[0].id);
    const r = await h(new Request('http://127.0.0.1/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: CH, messages: [{ role: 'user', content: 'hi' }] }) }));
    expect((await r.json() as any).choices[0].message.content).toBe('sealed answer');
    expect([undefined, 'near-v4', 'ehbp', 'chutes-v1', 'later-v9'].map((e2ee) => sendable({ e2ee }))).toEqual([true, true, true, true, false]);
  });
  it('--direct: a Chutes model is refused with the reason, before any request', async () => {
    let calls = 0;
    await expect(verifyEnclave({ model: CH, direct: true, fetchImpl: (async () => { calls++; return new Response('{}'); }) as any })).rejects.toThrow(/provider account/);
    expect(calls).toBe(0);
  });
});
