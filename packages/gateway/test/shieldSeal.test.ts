// S1-seal (prepared, off): the Shielded forwarder in simulation. The device checks the forwarder's document and seals
// its request; the gateway passes it on without reading it and books the cost from the trailer; the forwarder opens it,
// calls the provider with fixed privacy settings and seals the answer back.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createForwarder } from '../../enclave/src/forwarder.ts';
import { checkSealDoc, type SealDoc } from '../../attest/src/shieldSeal.ts';
import { sealShielded } from '../../attest/src/shieldSealRequest.ts';
import { sealRequest } from '../../attest/src/ehbp.ts';
import { KEM_XWING } from '../../attest/src/hpke.ts';
import { hexToBytes, bytesToHex, randomBytes } from '../../attest/src/bytes.ts';
import { sendSealedTo, SpendCap, ShieldedService, type ShieldedModel } from '../src/shielded.ts';
import { checkRecord, recordLeaf, signRecord, sameModel, RECORD_KIND, type ShieldRecord } from '../../attest/src/shieldRecord.ts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { ReceiptBook } from '../src/receipts.ts';
import { generatePrivateKey } from 'viem/accounts';

const COMPOSE = 'ab'.repeat(32);
const TOKEN = 'gw-' + 'x'.repeat(40);
const SECRET = 'Maria Lopez lives at 12 Elm Street';
const upstreamSeen: any[] = [];
const fakeProvider: typeof fetch = async (_u, init: any) => {
  upstreamSeen.push({ auth: init.headers.authorization, headers: Object.keys(init.headers).sort(), ref: init.headers['HTTP-Referer'], title: init.headers['X-Title'], body: JSON.parse(init.body) });
  const said = JSON.parse(init.body).messages.at(-1).content;
  const sse = `data: ${JSON.stringify({ id: 'gen-1', provider: 'X', choices: [{ delta: { content: `Echo: ${said}` } }] })}\n\n`
    + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { cost: 0.00042 } })}\n\ndata: [DONE]\n\n`;
  return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
};
const fw = createForwarder({ compose: COMPOSE, simulated: true, fetchImpl: fakeProvider });
let srv: http.Server, url = '';
const wire: Buffer[] = []; // every byte the gateway sent to the forwarder or got back
beforeAll(async () => {
  srv = http.createServer((q, s) => { q.on('data', (c) => wire.push(c)); const w = s.write.bind(s); s.write = ((c: any, ...a: any[]) => { wire.push(Buffer.from(c)); return w(c, ...a); }) as any; void fw.handle(q, s); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => srv.close());

const nonce = () => bytesToHex(randomBytes(32));
const doc = async (n: string) => (await (await fetch(`${url}/attestation?nonce=${n}`)).json()) as SealDoc;
const model = { id: 'shielded/acme/m1', upstream: 'acme/m1', tags: ['acme'], name: 'M1' } as unknown as ShieldedModel;
const req = (s: ReturnType<typeof sealShielded>) => ({ method: 'POST', path: '/v1/shielded', query: new URLSearchParams(), headers: s.headers as Record<string, string>, body: s.body, via: 'ohttp' as const });
async function drain(res: { stream?: AsyncIterable<Uint8Array> }, open: { push(b: Uint8Array, end?: boolean): string }) { let t = ''; for await (const c of res.stream!) t += open.push(c); return t; }

describe('S1-seal: the Shielded forwarder (simulation)', () => {
  it('refuses to serve before the owner provisions the provider key, and the document says so', async () => {
    const n = nonce(), d = await doc(n);
    expect(d.tee).toBe('simulated');
    expect((await checkSealDoc(d, n, { published: { compose: [COMPOSE] }, allowSimulated: true })).problems).toContain('forwarder has no provider key yet');
    expect((await fetch(`${url}/v1/shielded`, { method: 'POST', body: 'x' })).status).toBe(503);
  });

  it('takes the key once, sealed to its own key', async () => {
    const d = await doc(nonce());
    const bad = await fetch(`${url}/provision`, { method: 'POST', body: 'plain', headers: { 'ehbp-encapsulated-key': '00' } });
    expect(bad.status).toBe(400);
    const s = sealRequest(KEM_XWING, hexToBytes(d.ehbpKey), new TextEncoder().encode(JSON.stringify({ openrouterKey: 'sk-or-test-not-real', gatewayToken: TOKEN })));
    expect((await fetch(`${url}/provision`, { method: 'POST', body: s.body as BodyInit, headers: { 'ehbp-encapsulated-key': s.encHex } })).status).toBe(200);
    expect((await fetch(`${url}/provision`, { method: 'POST', body: s.body as BodyInit, headers: { 'ehbp-encapsulated-key': s.encHex } })).status).toBe(409);
  });

  it('the device accepts a simulated forwarder only in demo mode, and only a published configuration', async () => {
    const n = nonce(), d = await doc(n);
    expect(await checkSealDoc(d, n, { published: { compose: [COMPOSE] }, allowSimulated: true })).toEqual({ ok: true, simulated: true, problems: [] });
    expect((await checkSealDoc(d, n, { published: { compose: [COMPOSE] } })).problems).toContain('simulated forwarder');
    expect((await checkSealDoc(d, n, { published: { compose: ['cd'.repeat(32)] }, allowSimulated: true })).problems).toContain('configuration is not one r0 published');
    expect((await checkSealDoc(d, nonce(), { published: { compose: [COMPOSE] }, allowSimulated: true })).problems).toContain('nonce, key and configuration are not bound');
  });

  it('end to end: the gateway never sees the text, the provider gets fixed privacy settings, the cost is booked', async () => {
    const d = await doc(nonce());
    const cap = new SpendCap(undefined, 5);
    const est = 0.01; expect(cap.reserve(est)).toBe(true);
    const s = sealShielded(d, { model: model.id, messages: [{ role: 'user', content: SECRET }], max_tokens: 99999, rid: nonce() });
    wire.length = 0; upstreamSeen.length = 0;
    let back = 0;
    const res = await sendSealedTo({ cap, seal: { url, token: () => TOKEN } }, model, req(s), 500, est, () => back++, false);
    expect(res.status).toBe(200);
    const text = await drain(res, s.opener(res.headers!['ehbp-response-nonce']));
    expect(text).toContain(`Echo: ${SECRET}`);
    expect(text).not.toContain('gen-1'); // provider fields stay in the forwarder
    expect(back).toBe(0);
    for (const b of [...wire, Buffer.from(s.body)]) { expect(b.includes(Buffer.from('Maria'))).toBe(false); expect(b.includes(Buffer.from('Echo'))).toBe(false); }
    const up = upstreamSeen[0];
    expect(up.auth).toBe('Bearer sk-or-test-not-real');
    expect(up.body).toMatchObject({ model: 'acme/m1', max_tokens: 500, stream: true, provider: { zdr: true, data_collection: 'deny', only: ['acme'], allow_fallbacks: false } });
    expect(up.body.user).toBeUndefined();
    expect([up.headers, up.ref, up.title]).toEqual([['HTTP-Referer', 'X-Title', 'authorization', 'content-type'], 'https://app.r0.computer', 'r0']); // S1-terms
    expect(cap.state().spent).toBeCloseTo(0.00042, 6);
  });

  it('refuses a sealed model other than the one paid for, a wrong gateway token, and gives the credits back', async () => {
    const d = await doc(nonce());
    const cap = new SpendCap(undefined, 5);
    let back = 0;
    const s = sealShielded(d, { model: 'shielded/acme/expensive', messages: [{ role: 'user', content: 'hi' }], rid: nonce() });
    cap.reserve(0.01);
    const r1 = await sendSealedTo({ cap, seal: { url, token: () => TOKEN } }, model, req(s), 100, 0.01, () => back++, false);
    expect(r1.status).toBe(400); expect((r1.body as any).error).toMatch(/not the one paid for/);
    cap.reserve(0.01);
    const s2 = sealShielded(d, { model: model.id, messages: [{ role: 'user', content: 'hi' }], rid: nonce() });
    const r2 = await sendSealedTo({ cap, seal: { url, token: () => 'gw-wrong-' + 'y'.repeat(40) } }, model, req(s2), 100, 0.01, () => back++, false);
    expect(r2.status).toBe(502);
    expect(back).toBe(2);
    expect(cap.state().spent).toBe(0);
  });

  it('the gateway refuses sealed requests while the sealed path is off (production today)', async () => {
    const svc = new ShieldedService({ key: () => 'k', creditUsd: 0.001, dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'r0-seal-')) });
    const r = await svc.handle({ method: 'POST', path: '/v1/shielded', query: new URLSearchParams(), headers: { 'x-r0-sealed': '1', 'x-r0-model': model.id }, body: new Uint8Array(10), via: 'ohttp' }, 1e6);
    expect(r.status).toBe(404);
    expect((await svc.sealAttestation({ method: 'GET', path: '/v1/shielded/seal', query: new URLSearchParams({ nonce: nonce() }), headers: {}, body: new Uint8Array(), via: 'direct' })).status).toBe(404);
  });
});

describe('S1-seal: the owner provisioning tool', () => {
  it('checks the document before it hands over the key, and refuses an unpublished configuration', async () => {
    const { provision } = await import('../../enclave/src/provision.ts');
    const f2 = createForwarder({ compose: COMPOSE, simulated: true, fetchImpl: fakeProvider });
    const s2 = http.createServer((q, s) => { void f2.handle(q, s); });
    await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r));
    const u2 = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
    try {
      await expect(provision(u2, { compose: ['cd'.repeat(32)] }, 'sk-or-test-not-real', { simulated: true })).rejects.toThrow(/not one r0 published/);
      await expect(provision(u2, { compose: [COMPOSE] }, 'sk-or-test-not-real')).rejects.toThrow(/simulated forwarder/);
      expect(f2.provisioned()).toBe(false);
      const { gatewayToken } = await provision(u2, { compose: [COMPOSE] }, 'sk-or-test-not-real', { simulated: true });
      expect(gatewayToken).toMatch(/^gw-[0-9a-f]{64}$/);
      expect(f2.provisioned()).toBe(true);
      await expect(provision(u2, { compose: [COMPOSE] }, 'sk-or-test-not-real', { simulated: true })).rejects.toThrow(/already has a key/);
    } finally { s2.close(); }
  });
});

// PHALA-shield: the forwarder signs a record of what went to the provider and what came back; the device checks it.
describe('PHALA-shield: the Shielded record', () => {
  const said: any[] = [];
  const provider: typeof fetch = async (_u, init: any) => {
    const b = JSON.parse(init.body); said.push(b);
    const tool = !!b.tools;
    const sse = (tool
      ? `data: ${JSON.stringify({ model: 'acme/m1-20260101', choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'look', arguments: '{"q":"x"}' } }] } }] })}\n\n`
      : `data: ${JSON.stringify({ model: 'acme/m1-20260101', choices: [{ delta: { content: 'Hello ' } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: { content: '[NAME_1]' } }] })}\n\n`)
      + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { cost: 0.9, prompt_tokens: 1000, completion_tokens: 200 } })}\n\ndata: [DONE]\n\n`;
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const f3 = createForwarder({ compose: COMPOSE, simulated: true, fetchImpl: provider, providerKey: 'sk-or-test-not-real', gatewayToken: TOKEN } as any);
  let s3: http.Server, u3 = '';
  beforeAll(async () => { s3 = http.createServer((q, s) => { void f3.handle(q, s); }); await new Promise<void>((r) => s3.listen(0, '127.0.0.1', r)); u3 = `http://127.0.0.1:${(s3.address() as AddressInfo).port}`; });
  afterAll(() => s3.close());
  const priced = { ...model, inPerTok: 1e-6, outPerTok: 4e-6, tools: true } as ShieldedModel;
  const msgs = [{ role: 'user', content: 'Say hi to [NAME_1]' }];
  async function turn(o: { rid?: string; program?: boolean; composes?: string[] } = {}) {
    const d = (await (await fetch(`${u3}/attestation?nonce=${nonce()}`)).json()) as SealDoc;
    const rid = o.rid ?? nonce();
    const s = sealShielded(d, { model: priced.id, messages: msgs, rid, ...(o.program ? { tools: [{ type: 'function', function: { name: 'look', parameters: { type: 'object' } } }] } : {}) });
    const cap = new SpendCap(undefined, 5); cap.reserve(0.05);
    const got: ShieldRecord[] = [];
    const r = req(s); if (o.program) r.headers['x-r0-program'] = 't1';
    const res = await sendSealedTo({ cap, seal: { url: u3, token: () => TOKEN, onRecord: (x) => got.push(x), composes: o.composes ?? [COMPOSE] } }, priced, r, 500, 0.05, () => {}, false);
    expect(res.status).toBe(200);
    const text = await drain(res, s.opener(res.headers!['ehbp-response-nonce']));
    const frames = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6));
    expect(frames.at(-1)).toBe('[DONE]');
    const evs = frames.slice(0, -1).map((x) => JSON.parse(x));
    const last = evs.at(-1);
    expect(last.r0_record.kind).toBe(RECORD_KIND); // the record comes last, inside the sealed answer
    let answer = '';
    for (const e of evs.slice(0, -1)) { const dl = e.choices?.[0]?.delta; if (dl?.content) answer += dl.content; if (dl?.tool_calls) answer += JSON.stringify(dl.tool_calls); }
    return { d, rid, rec: last.r0_record as ShieldRecord, salt: last.salt as string, answer, got, cap };
  }

  it('a sealed answer carries a signed record that checks on the device; the cap is booked from the tokens; it goes to the batch', async () => {
    const t = await turn();
    expect(t.d.signKey).toBe(f3.signKey);
    const c = checkRecord(t.rec, { signKey: t.d.signKey, composes: [COMPOSE], rid: t.rid, salt: t.salt, messages: msgs, answer: t.answer, model: 'acme/m1' });
    expect(c.checks.map((x) => [x.id, x.status])).toEqual([['signature', 'pass'], ['key', 'pass'], ['code', 'pass'], ['request', 'pass'], ['question', 'pass'], ['answer', 'pass'], ['model', 'pass']]);
    expect(c.ok).toBe(true);
    expect(t.answer).toBe('Hello [NAME_1]');
    expect(t.rec).toMatchObject({ host: 'openrouter.ai', model: 'acme/m1-20260101', tokens: { prompt: 1000, completion: 200 }, compose: COMPOSE });
    expect(t.cap.state().spent).toBeCloseTo(1000 * 1e-6 + 200 * 4e-6, 9); // r0's prices, not the provider's cost figure (0.9)
    expect(t.got).toEqual([t.rec]);
    expect(JSON.stringify(t.rec)).not.toContain(t.salt); // the gateway gets the record, never the salt
  });

  it('fails a changed answer, a changed model name, another key, a replayed record and an unpublished build', async () => {
    const t = await turn();
    const x = { signKey: t.d.signKey, composes: [COMPOSE], rid: t.rid, salt: t.salt, messages: msgs, answer: t.answer, model: 'acme/m1' };
    const st = (r: ShieldRecord, o: Partial<typeof x> = {}) => Object.fromEntries(checkRecord(r, { ...x, ...o }).checks.map((c) => [c.id, c.status]));
    expect(st(t.rec, { answer: 'Hello [NAME_2]' }).answer).toBe('fail');
    expect(st(t.rec, { messages: [{ role: 'user', content: 'Say bye' }] }).question).toBe('fail');
    expect(st({ ...t.rec, model: 'acme/m1' }).signature).toBe('fail'); // the model name is signed
    expect(st(t.rec, { model: 'acme/m2' }).model).toBe('fail');
    const other = ed25519.utils.randomSecretKey();
    const forged = signRecord({ ...t.rec }, other);
    expect(st(forged).signature).toBe('pass');
    expect(st(forged).key).toBe('fail'); // signed, but not by the key the quote bound
    const t2 = await turn();
    expect(st(t.rec, { rid: t2.rid }).request).toBe('fail'); // an older record cannot stand for a new request
    expect(st(t.rec, { composes: ['cd'.repeat(32)] }).code).toBe('fail');
    const t3 = await turn({ composes: ['cd'.repeat(32)] });
    expect(t3.got).toEqual([]); // the gateway batches only records of published builds
    expect(sameModel('openai/gpt-5-mini', 'gpt-5-mini-2026-08-07')).toBe(true);
    expect(sameModel('openai/gpt-5-mini', 'openai/gpt-5')).toBe(false);
  });

  it('programs: tool calls are part of the signed answer', async () => {
    const t = await turn({ program: true });
    expect(said.at(-1).tools?.[0]?.function?.name).toBe('look');
    expect(t.answer).toContain('"look"');
    expect(checkRecord(t.rec, { signKey: t.d.signKey, rid: t.rid, salt: t.salt, answer: t.answer }).ok).toBe(true);
    expect(checkRecord(t.rec, { signKey: t.d.signKey, rid: t.rid, salt: t.salt, answer: '' }).ok).toBe(false);
  });

  it('refuses a sealed request without a request id', async () => {
    const d = (await (await fetch(`${u3}/attestation?nonce=${nonce()}`)).json()) as SealDoc;
    const s = sealShielded(d, { model: priced.id, messages: msgs, rid: 'nope' });
    const cap = new SpendCap(undefined, 5); cap.reserve(0.05);
    let back = 0;
    const res = await sendSealedTo({ cap, seal: { url: u3, token: () => TOKEN } }, priced, req(s), 500, 0.05, () => back++, false);
    expect(res.status).toBe(400);
    expect((res.body as any).error).toMatch(/request id/);
    expect(back).toBe(1);
  });

  it('records go into the batch counted apart from receipts, also across a restart', async () => {
    const t = await turn();
    const sent: { root: string; count: number }[] = [];
    const c: any = { writable: true, info: { network: 'base', chainId: 8453, anchor: '0x9a9ca74d4927d2b8636e1faaf253b30f5fe58a55' }, anchoredTx: async () => undefined,
      anchorRoot: async (root: string, count: number) => { sent.push({ root, count }); return '0x' + '11'.repeat(32); }, anchoredWhere: async () => ({ block: 7, batch: 0 }) };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0sr-'));
    const book = new ReceiptBook(dir, generatePrivateKey(), () => c);
    expect(book.addShielded(recordLeaf(t.rec))).toBe('added');
    expect(book.addShielded(recordLeaf(t.rec))).toBe('known');
    const again = new ReceiptBook(dir, generatePrivateKey(), () => c);
    await again.anchor();
    expect(sent).toEqual([{ root: expect.any(String), count: 0 }]); // not a receipt
    expect(again.list(8453).batches[0]).toMatchObject({ shielded: 1, leaves: [recordLeaf(t.rec)] });
    expect(again.proof(recordLeaf(t.rec)).status).toBe('anchored');
  });
});
