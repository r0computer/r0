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
import { checkSealDoc, sealShielded, type SealDoc } from '../../attest/src/shieldSeal.ts';
import { sealRequest } from '../../attest/src/ehbp.ts';
import { KEM_XWING } from '../../attest/src/hpke.ts';
import { hexToBytes, bytesToHex, randomBytes } from '../../attest/src/bytes.ts';
import { sendSealedTo, SpendCap, ShieldedService, type ShieldedModel } from '../src/shielded.ts';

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
    const s = sealShielded(d, { model: model.id, messages: [{ role: 'user', content: SECRET }], max_tokens: 99999 });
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
    const s = sealShielded(d, { model: 'shielded/acme/expensive', messages: [{ role: 'user', content: 'hi' }] });
    cap.reserve(0.01);
    const r1 = await sendSealedTo({ cap, seal: { url, token: () => TOKEN } }, model, req(s), 100, 0.01, () => back++, false);
    expect(r1.status).toBe(400); expect((r1.body as any).error).toMatch(/not the one paid for/);
    cap.reserve(0.01);
    const s2 = sealShielded(d, { model: model.id, messages: [{ role: 'user', content: 'hi' }] });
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
