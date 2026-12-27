// P6g: image generation, sealed (NEAR E2EE v4) end to end; the gateway forwards the envelope and takes flat credits.
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream, MOCK_IMAGES, demoPng } from '../src/upstream/mock.ts';
import { NearUpstream } from '../src/upstream/near.ts';
import { screenImage, creditsPerImage, parseCatalogEntry, kindOf, screen } from '../src/upstream/nearCatalog.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpFetch, ohttpJson, collect } from '../../attest/src/client.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url, b64urlDecode, dec, enc, bytesToHex } from '../../attest/src/bytes.ts';
import { encryptRequest, decryptRequest, KIND_RESPONSE } from '../../attest/src/e2ee.ts';
import { verifyMockReport } from '../../attest/src/mock.ts';
import { openImageReply, imageType } from '../../app/src/lib/imagegen.ts';
import { ed25519 } from '@noble/curves/ed25519.js';

const logs: string[] = [];
let f: typeof fetch, cfg: any, o: any;
const getCredits = async (n: number) => {
  const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
  const j = await (await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) })).json();
  return Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(j.responses[i]))));
};
const PATH = '/v1/images/generations';
async function key(model: string) {
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const rep = await ohttpJson(o, 'GET', `/attest/report?model=${encodeURIComponent(model)}&nonce=${nonce}`);
  expect(rep.status).toBe(200);
  return verifyMockReport(rep.data, nonce, model).identity!.e2eeKey!;
}

beforeAll(async () => {
  setLogSink((l) => logs.push(l));
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 80, relayLimitPerMin: 1000, maxBody: 1_500_000 });
  f = inProcessFetch(app.handle);
  cfg = await (await f('/api/config')).json();
  o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
});

describe('P6g image generation', () => {
  it('config lists image models apart from chat models', () => {
    expect(cfg.imageModels.map((m: any) => m.id)).toEqual([MOCK_IMAGES[0].id]);
    expect(cfg.models.some((m: any) => m.id === MOCK_IMAGES[0].id)).toBe(false);
  });

  it('a sealed prompt is answered with a sealed PNG; r0 sees neither', async () => {
    const m = MOCK_IMAGES[0];
    const SECRET = 'a lighthouse that must stay sealed';
    const sess = encryptRequest(await key(m.id), PATH, { model: m.id, prompt: SECRET, n: 1, size: '512x512', response_format: 'b64_json' });
    const credits = await getCredits(m.credits);
    const res = await ohttpFetch(o, 'POST', '/v1/image', [['x-r0-model', m.id], ['x-r0-credits', credits.join(',')], ...Object.entries(sess.headers)], enc.encode(JSON.stringify(sess.body)));
    expect(res.status).toBe(200);
    const raw = await collect(res.body);
    expect(dec.decode(raw)).not.toContain('b64_json');
    expect(Object.keys(sess.body).sort()).toEqual(['encrypted_request', 'model']); // NEAR refuses an outer "stream" here
    const img = openImageReply(sess, raw);
    expect(img.type).toBe('image/png');
    expect(bytesToHex(img.bytes)).toBe(bytesToHex(demoPng(SECRET)));
    expect(logs.join('\n')).not.toContain(SECRET);
    expect(logs.some((l) => /"event":"image".*"credits":2/.test(l))).toBe(true);
  });

  it('refuses plaintext, streams, wrong credits, and gives credits back on provider errors', async () => {
    const m = MOCK_IMAGES[0];
    const plain = await ohttpFetch(o, 'POST', '/v1/image', [['x-r0-model', m.id], ['x-r0-credits', 'a,b']], enc.encode(JSON.stringify({ model: m.id, prompt: 'hi' })));
    expect(plain.status).toBe(400);
    const k = await key(m.id);
    const streamed = encryptRequest(k, PATH, { model: m.id, prompt: 'x', stream: true, response_format: 'b64_json' });
    const r2 = await ohttpFetch(o, 'POST', '/v1/image', [['x-r0-model', m.id], ['x-r0-credits', 'a,b'], ...Object.entries(streamed.headers)], enc.encode(JSON.stringify(streamed.body)));
    expect(r2.status).toBe(400);
    const odd = encryptRequest(k, PATH, { model: m.id, prompt: 'x', response_format: 'b64_json' });
    const r2b = await ohttpFetch(o, 'POST', '/v1/image', [['x-r0-model', m.id], ['x-r0-credits', 'a,b'], ...Object.entries(odd.headers)], enc.encode(JSON.stringify({ ...odd.body, stream: 'readable text' })));
    expect(r2b.status).toBe(400);
    const one = encryptRequest(k, PATH, { model: m.id, prompt: 'x', response_format: 'b64_json' });
    const r3 = await ohttpFetch(o, 'POST', '/v1/image', [['x-r0-model', m.id], ['x-r0-credits', 'a'], ...Object.entries(one.headers)], enc.encode(JSON.stringify(one.body)));
    expect(r3.status).toBe(402);
    const unknown = await ohttpFetch(o, 'POST', '/v1/image', [['x-r0-model', 'demo/llama-sim'], ['x-r0-credits', 'a']], enc.encode('{}'));
    expect(unknown.status).toBe(404);
    // simulated outage: the same tokens work again afterwards
    const out = encryptRequest(k, PATH, { model: m.id, prompt: '#outage', response_format: 'b64_json' });
    const credits = await getCredits(m.credits);
    const r4 = await ohttpFetch(o, 'POST', '/v1/image', [['x-r0-model', m.id], ['x-r0-credits', credits.join(',')], ...Object.entries(out.headers)], enc.encode(JSON.stringify(out.body)));
    expect(r4.status).toBe(503);
    const again = encryptRequest(k, PATH, { model: m.id, prompt: 'fine', response_format: 'b64_json' });
    const r5 = await ohttpFetch(o, 'POST', '/v1/image', [['x-r0-model', m.id], ['x-r0-credits', credits.join(',')], ...Object.entries(again.headers)], enc.encode(JSON.stringify(again.body)));
    expect(r5.status).toBe(200);
  });

  it('the app refuses a reply that is not sealed, is tampered, or is not an image', () => {
    const sk = crypto.getRandomValues(new Uint8Array(32));
    const pub = bytesToHex(ed25519.getPublicKey(sk));
    const sess = encryptRequest(pub, PATH, { model: 'm/x', prompt: 'p', response_format: 'b64_json' });
    const srv = decryptRequest(sk, sess.headers, sess.body, PATH);
    expect(srv.payload.prompt).toBe('p');
    const png = demoPng('p', 8, 8);
    const good = { id: 'img-1', created: 1, encrypted_response: srv.seal({ id: 'img-1', data: [{ b64_json: Buffer.from(png).toString('base64') }] }, KIND_RESPONSE, 0, true) };
    expect(openImageReply(sess, enc.encode(JSON.stringify(good))).type).toBe('image/png');
    expect(() => openImageReply(sess, enc.encode(JSON.stringify({ data: [{ b64_json: 'AAAA' }] })))).toThrow(/not encrypted/);
    expect(() => openImageReply(sess, enc.encode(JSON.stringify({ ...good, id: 'img-2' })))).toThrow(/id/);
    const flipped = good.encrypted_response.slice(0, -2) + (good.encrypted_response.endsWith('00') ? '01' : '00');
    expect(() => openImageReply(sess, enc.encode(JSON.stringify({ ...good, encrypted_response: flipped })))).toThrow();
    const svg = { id: 'img-1', encrypted_response: srv.seal({ id: 'img-1', data: [{ b64_json: Buffer.from('<svg onload=alert(1)>').toString('base64') }] }, KIND_RESPONSE, 0, true) };
    expect(() => openImageReply(sess, enc.encode(JSON.stringify(svg)))).toThrow(/not a PNG/);
    expect(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
  });
});

describe('P6g NEAR image models', () => {
  const flux = parseCatalogEntry({
    modelId: 'black-forest-labs/FLUX.2-klein-4B', inputCostPerToken: { amount: 1000, scale: 9 }, outputCostPerToken: { amount: 1000, scale: 9 }, costPerImage: { amount: 12000000, scale: 9 },
    metadata: { modelDisplayName: 'FLUX.2-klein-4B', providerType: 'vllm', attestationSupported: true, architecture: { inputModalities: ['text'], outputModalities: ['image'] } },
  })!;
  it('screens and prices image entries (12 credits = 0.012 USD)', () => {
    expect(kindOf(flux)).toBe('image generation');
    expect(screen(flux)).toMatch(/not a chat model/);
    expect(screenImage(flux)).toBeUndefined();
    expect(screenImage({ ...flux, providerType: 'external' })).toMatch(/third-party/);
    expect(screenImage({ ...flux, attestationSupported: false })).toMatch(/no attestation/);
    expect(screenImage({ ...flux, imagePrice: undefined })).toMatch(/price/);
    expect(creditsPerImage(flux.imagePrice!)).toBe(12);
  });

  it('lists an image model only after its full check passes, and forwards to /v1/images/generations', async () => {
    let verdict: 'verified' | 'failed' = 'verified', reportDown = false, external = false;
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: any) => {
      calls.push(String(url));
      if (String(url).includes('/v1/model/list')) return new Response(JSON.stringify({ models: [{ modelId: flux.id, costPerImage: { amount: 12000000, scale: 9 }, metadata: { modelDisplayName: 'FLUX.2-klein-4B', providerType: external ? 'external' : 'vllm', attestationSupported: true, architecture: { inputModalities: ['text'], outputModalities: ['image'] } } }] }));
      if (String(url).includes('/v1/attestation/report')) return reportDown ? new Response('down', { status: 503 }) : new Response('{}');
      if (String(url).endsWith('/v1/images/generations')) { expect(init.headers.authorization).toBe('Bearer k'); return new Response('{"encrypted_response":"00"}'); }
      return new Response('', { status: 404 });
    }) as any;
    const up = new NearUpstream('k', fetchImpl, 'https://near.test', { verify: async () => ({ state: verdict, checks: [], identity: { teeType: 'Intel TDX' } } as any) });
    await up.refresh();
    expect(up.imageModels().map((m) => [m.id, m.credits])).toEqual([[flux.id, 12]]);
    expect(up.models()).toEqual([]);
    expect(up.lastCheck!.results[0]).toMatchObject({ offered: true, kind: 'image generation' });
    const r = await up.image(flux.id, { 'x-encryption-version': '4' }, enc.encode('{}'));
    expect(r.status).toBe(200);
    // could not be checked (attestation unreachable): kept for KEEP_UNCHECKED_ROUNDS rounds, then dropped
    reportDown = true;
    await up.refresh(); await up.refresh();
    expect(up.imageModels().length).toBe(1);
    await up.refresh();
    expect(up.imageModels()).toEqual([]);
    reportDown = false;
    await up.refresh();
    expect(up.imageModels().length).toBe(1);
    // screened out (now proxied to a third party): dropped at once
    external = true;
    await up.refresh();
    expect(up.imageModels()).toEqual([]);
    external = false;
    await up.refresh();
    expect(up.imageModels().length).toBe(1);
    verdict = 'failed';
    await up.refresh();
    expect(up.imageModels()).toEqual([]);
    expect((await up.image(flux.id, {}, enc.encode('{}'))).status).toBe(404);
  });
});
