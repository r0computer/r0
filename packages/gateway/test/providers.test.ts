import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createApp, sealedFrames } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { MockEhbpUpstream, MOCK_B_MODELS } from '../src/upstream/mockEhbp.ts';
import { MultiUpstream } from '../src/upstream/multi.ts';
import { idleUpstream } from '../src/upstream/idle.ts';
import { TinfoilUpstream, TINFOIL_CANDIDATES } from '../src/upstream/tinfoil.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson, ohttpFetch, collect } from '../../attest/src/client.ts';
import { sealedChat } from '../../attest/src/sealedChat.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { verifyMockEhbpReport, MOCK_EHBP_HOST } from '../../attest/src/mock.ts';
import { newNonce } from '../../attest/src/near.ts';
import { b64url, b64urlDecode, enc, dec } from '../../attest/src/bytes.ts';
import type { Upstream } from '../src/upstream/types.ts';

const logs: string[] = [];
const SECRET = 'my passport number is X1234567';

async function setup(extra: Partial<{ second: Upstream }> = {}) {
  setLogSink((l) => logs.push(l));
  const upstream = new MultiUpstream([
    { id: 'near-ai', name: 'NEAR AI', up: await MockUpstream.create(0) },
    { id: 'tinfoil', name: 'Tinfoil', up: extra.second ?? new MockEhbpUpstream(0) },
  ]);
  const app = createApp({ upstream, issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_500_000 });
  const f = inProcessFetch(app.handle);
  const cfg = await (await f('/api/config')).json();
  const o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
  const getCredits = async (n: number) => {
    const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
    const j = await (await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) })).json();
    return Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(j.responses[i]))));
  };
  return { app, f, cfg, o, getCredits, upstream };
}

describe('two providers behind one gateway', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { s = await setup(); });

  it('config lists both providers and marks models that share weights', () => {
    expect(s.cfg.providers.map((p: any) => `${p.id}:${p.name}:${p.status}`)).toEqual(['r0-demo:Demo provider:demo', 'r0-demo-b:Demo provider B:demo']);
    const b = s.cfg.models.find((m: any) => m.id === MOCK_B_MODELS[0].id);
    const a = s.cfg.models.find((m: any) => m.id === 'demo/llama-sim');
    expect(b.e2ee).toBe('ehbp');
    expect(b.weights).toBe(a.weights);
  });

  it('attest -> seal (X-Wing) -> chat with the second provider; r0 logs nothing of the content', async () => {
    const model = MOCK_B_MODELS[0].id;
    const nonce = newNonce();
    const rep = await ohttpJson(s.o, 'GET', `/attest/report?model=${encodeURIComponent(model)}&nonce=${nonce}`);
    const v = verifyMockEhbpReport(rep.data, nonce, model);
    expect(v.state).toBe('demo');
    expect(v.identity?.e2eeKem).toBe('xwing');
    let text = '', fin: any;
    for await (const ev of sealedChat(s.o, { model, providerModel: 'llama-sim', e2eeKey: v.identity!.e2eeKey!, kem: 'xwing', host: v.identity!.host!, messages: [{ role: 'user', content: SECRET }], credits: (n) => s.getCredits(1 + Math.floor((n - 1) / 65536)) })) {
      if (ev.delta) text += ev.delta;
      if (ev.finish) fin = ev.finish;
    }
    expect(text).toMatch(/simulated provider B/);
    expect(text).toMatch(/5 words/);
    expect(fin.requestHash).toMatch(/^[0-9a-f]{64}$/);
    const all = logs.join('\n');
    expect(all).not.toMatch(/passport|X1234567/);
    expect(all).toContain('"model":"demo-b/llama-sim"');
  });

  it('refuses plaintext, a wrong-size key and a foreign enclave host', async () => {
    const model = MOCK_B_MODELS[0].id;
    const post = async (headers: [string, string][], body: Uint8Array) => {
      const r = await ohttpFetch(s.o, 'POST', '/v1/chat', [['x-r0-model', model], ['x-r0-credits', (await s.getCredits(1)).join(',')], ...headers], body);
      return { status: r.status, text: dec.decode(await collect(r.body)) };
    };
    const plain = enc.encode(JSON.stringify({ model: 'llama-sim', messages: [{ role: 'user', content: SECRET }] }));
    expect((await post([['ehbp-encapsulated-key', 'ab'.repeat(1120)], ['x-r0-enclave-host', MOCK_EHBP_HOST]], plain)).text).toMatch(/end-to-end encrypted/);
    const framed = new Uint8Array(40); new DataView(framed.buffer).setUint32(0, 36);
    expect((await post([['ehbp-encapsulated-key', 'ab'.repeat(33)], ['x-r0-enclave-host', MOCK_EHBP_HOST]], framed)).text).toMatch(/end-to-end encrypted/);
    const r = await post([['ehbp-encapsulated-key', 'ab'.repeat(1120)], ['x-r0-enclave-host', 'evil.example']], framed);
    expect(r.status).toBe(400);
    expect(r.text).toMatch(/unknown enclave host/);
  });

  it('serves a provider attestation by provider id, and 404 for unknown providers', async () => {
    const n = newNonce();
    expect((await ohttpJson(s.o, 'GET', `/attest/provider?provider=tinfoil&nonce=${n}`)).data.kind).toBe('ehbp');
    expect((await ohttpJson(s.o, 'GET', `/attest/provider?provider=nope&nonce=${n}`)).status).toBe(404);
  });

  it('sealedFrames accepts only well-formed sealed frame sequences', () => {
    expect(sealedFrames(enc.encode('{"model":"x","messages":[]}'))).toBe(false);
    const f = new Uint8Array(24); new DataView(f.buffer).setUint32(0, 20);
    expect(sealedFrames(f)).toBe(true);
    expect(sealedFrames(f.subarray(0, 23))).toBe(false);
  });
});

describe('MultiUpstream', () => {
  it('in live mode, simulated providers are left out; idle providers with public attestation show as attest-only', async () => {
    const live: Upstream = { name: 'near-ai', mode: 'live', models: () => [{ id: 'Q/x', name: 'x', provider: 'near-ai', credits: 1, context: 1, maxOutput: 1 }], report: async () => ({ status: 200, body: new Uint8Array(), contentType: 'x' }), chat: async () => ({ status: 200, contentType: 'x', stream: (async function* () {})() }) };
    const u = new MultiUpstream([
      { id: 'near-ai', name: 'NEAR AI', up: live },
      { id: 'tinfoil', name: 'Tinfoil', up: idleUpstream('tinfoil'), publicReport: async () => ({ status: 200, body: enc.encode('{}'), contentType: 'application/json' }) },
      { id: 'sim', name: 'Sim', up: new MockEhbpUpstream(0) },
    ]);
    expect(u.mode).toBe('live');
    expect(u.models().map((m) => m.id)).toEqual(['Q/x']);
    expect(u.providers()).toEqual([{ id: 'near-ai', name: 'NEAR AI', status: 'live', models: 1 }, { id: 'tinfoil', name: 'Tinfoil', status: 'attest-only', models: 0 }]);
    expect((await u.providerReport('tinfoil', '00'.repeat(32)))?.status).toBe(200);
    expect((await u.chat('demo-b/llama-sim', {}, new Uint8Array())).status).toBe(404); // hidden simulated provider owns nothing
  });
});

describe('TinfoilUpstream (recorded attestation, no network)', () => {
  const doc = readFileSync(new URL('../../../tests/fixtures/tinfoil/router-doc.json', import.meta.url), 'utf8');
  const meta = JSON.parse(readFileSync(new URL('../../../tests/fixtures/tinfoil/router-doc.meta.json', import.meta.url), 'utf8'));
  const calls: { url: string; init: any }[] = [];
  const fake = (async (url: string, init: any = {}) => {
    calls.push({ url, init });
    if (url.startsWith('https://atc.tinfoil.sh/router-attestation')) return new Response(doc, { headers: { 'tinfoil-router-host': meta.host } });
    if (url.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'gpt-oss-120b' }, { id: 'gemma4-31b' }] }));
    if (url.endsWith('/v1/chat/completions')) return new Response(new Uint8Array([0, 0, 0, 0]), { headers: { 'ehbp-response-nonce': 'ab'.repeat(32), 'content-type': 'text/event-stream' } });
    return new Response('no', { status: 404 });
  }) as any;

  it('U-effort: a model offers Quick only with a level the provider lists for it', async () => {
    const f = (async (url: string, init: any) => url.endsWith('/v1/models') ? new Response(JSON.stringify({ data: [
      { id: 'gpt-oss-120b', reasoning: true, supported_efforts: ['low', 'medium', 'high'] },
      { id: 'gemma4-31b', reasoning: true, supported_efforts: ['none', 'low', 'max'] },
      { id: 'glm-5-3', reasoning: true, supported_efforts: ['max', 'user-1234'] },
      { id: 'llama3-3-70b', reasoning: false, supported_efforts: ['low'] },
      { id: 'kimi-k3-1-pro' },
    ] })) : fake(url, init)) as any;
    const t = new TinfoilUpstream('KEY', f, undefined, () => new Date(meta.fetchedAt));
    await t.refresh(meta.nonce);
    expect(Object.fromEntries(t.models().map((m) => [m.id.slice(8), m.quick]))).toEqual({ 'gpt-oss-120b': 'low', 'gemma4-31b': 'none', 'glm-5-3': undefined, 'llama3-3-70b': undefined, 'kimi-k3-1-pro': undefined });
  });
  it('U-tinfoil64k: each Tinfoil model charges its input price for every extra 64 KiB, not a flat 1', () => {
    expect(Object.fromEntries(TINFOIL_CANDIDATES.map((m) => [m.id.slice(8), m.creditsPer64k]))).toEqual({
      'deepseek-v4-1-flash-1214': 10, 'gpt-oss-120b': 3, 'gemma4-31b': 7, 'deepseek-v4-1-flash': 10, 'glm-5-3': 30, 'kimi-k3-1-pro': 66, 'inkling-2-small': 5, 'llama3-3-70b': 29 });
  });
  it('U-inkling2: Inkling 2 Small is offered when listed, marked experimental, reads images, priced from Tinfoil', async () => {
    const f = (async (url: string, init: any) => url.endsWith('/v1/models') ? new Response(JSON.stringify({ data: [{ id: 'gpt-oss-120b' }, { id: 'inkling-2-small', experimental: true, multimodal: true }] })) : fake(url, init)) as any;
    const t = new TinfoilUpstream('KEY', f, undefined, () => new Date(meta.fetchedAt));
    await t.refresh(meta.nonce);
    const m = t.models().find((x) => x.id === 'tinfoil/inkling-2-small')!;
    expect(m).toMatchObject({ name: 'Inkling 2 Small', experimental: true, images: true, credits: 3, creditsPer64k: 5, family: 'Inkling', e2ee: 'ehbp', weights: 'thinkingmachines/Inkling-2-Small' });
    expect(t.models().find((x) => x.id === 'tinfoil/gpt-oss-120b')!.experimental).toBeUndefined();
  });
  it('U-gemmaimages: Gemma 4 31B reads images (live image check 2026-12-22), Llama does not', () => {
    const img = Object.fromEntries(TINFOIL_CANDIDATES.map((m) => [m.id.slice(8), !!m.images]));
    expect(img).toMatchObject({ 'gemma4-31b': true, 'inkling-2-small': true, 'llama3-3-70b': false, 'gpt-oss-120b': false });
  });
  it('offers only listed models after the router attestation verifies', async () => {
    const t = new TinfoilUpstream('KEY', fake, undefined, () => new Date(meta.fetchedAt));
    await t.refresh(meta.nonce);
    expect(t.models().map((m) => m.id)).toEqual(['tinfoil/gpt-oss-120b', 'tinfoil/gemma4-31b']);
    // P3c: each offered model carries the time of the router check (and whether it passed only partly)
    for (const m of t.models()) {
      expect(m.checkedAt).toBe(new Date(meta.fetchedAt).toISOString());
      expect(typeof m.checkedPartly === 'undefined' || m.checkedPartly === true).toBe(true);
    }
  }, 30_000);

  it('the gate: only the AMD floor warning keeps models offered (review 92a)', async () => {
    const { routerUsable } = await import('../src/upstream/tinfoil.ts');
    expect(routerUsable({ state: 'verified', checks: [] })).toBe(true);
    expect(routerUsable({ state: 'degraded', checks: [{ id: 'amd', status: 'warn' }, { id: 'quote', status: 'pass' }] })).toBe(true);
    expect(routerUsable({ state: 'degraded', checks: [{ id: 'amd', status: 'warn' }, { id: 'pq', status: 'warn' }] })).toBe(false);
    expect(routerUsable({ state: 'failed', checks: [{ id: 'amd', status: 'warn' }] })).toBe(false);
  });

  it('offers nothing when the attestation does not verify', async () => {
    const t = new TinfoilUpstream('KEY', fake, undefined, () => new Date(meta.fetchedAt));
    await t.refresh('22'.repeat(32)); // the recorded document answers another nonce
    expect(t.models()).toEqual([]);
  }, 30_000);

  it('U-delist: a failed router check takes listed models off at once; unreachable rounds keep them for a while', async () => {
    let mode: 'ok' | 'down' | 'nolist' | 'emptylist' = 'ok';
    const f = (async (url: string, init: any) => {
      if (mode === 'down') throw new Error('down');
      if (mode === 'nolist' && url.endsWith('/v1/models')) return new Response('busy', { status: 503 });
      // self-audit 2026-12-22: an empty list is a provider blip, not a verdict that every model is gone
      if (mode === 'emptylist' && url.endsWith('/v1/models')) return new Response('{"data":[]}', { status: 200 });
      return fake(url, init);
    }) as any;
    const t = new TinfoilUpstream('KEY', f, undefined, () => new Date(meta.fetchedAt));
    await t.refresh(meta.nonce);
    expect(t.models()).toHaveLength(2);
    await t.refresh('22'.repeat(32)); // reachable, but the report does not verify
    expect(t.models()).toEqual([]);
    for (const m of ['down', 'nolist', 'emptylist'] as const) {
      mode = 'ok'; await t.refresh(meta.nonce);
      mode = m;
      for (let i = 0; i < 2; i++) { await t.refresh(meta.nonce); expect(t.models(), `${m} ${i}`).toHaveLength(2); }
      await t.refresh(meta.nonce);
      expect(t.models(), m).toEqual([]);
    }
  }, 60_000);

  it('report wraps host + document; chat forwards sealed body only to Tinfoil hosts, with the key', async () => {
    const t = new TinfoilUpstream('KEY', fake);
    const r = JSON.parse(dec.decode((await t.report('x', meta.nonce)).body));
    expect(r.host).toBe(meta.host);
    expect(r.document).toBe(doc);
    calls.length = 0;
    const bad = await t.chat('tinfoil/gpt-oss-120b', { 'x-r0-enclave-host': 'attacker.example', 'ehbp-encapsulated-key': 'ab' }, new Uint8Array(8));
    expect(bad.status).toBe(400);
    expect(calls).toEqual([]);
    const ok = await t.chat('tinfoil/gpt-oss-120b', { 'x-r0-enclave-host': 'router-3.tinfoil.sh', 'ehbp-encapsulated-key': 'ab'.repeat(1120) }, new Uint8Array(8));
    expect(calls[0].url).toBe('https://router-3.tinfoil.sh/v1/chat/completions');
    expect(calls[0].init.headers.authorization).toBe('Bearer KEY');
    expect(calls[0].init.headers['ehbp-encapsulated-key']).toHaveLength(2240);
    expect(ok.headers?.['ehbp-response-nonce']).toBe('ab'.repeat(32));
    // U-bind: the sealed body is held to the paid model, its output limit and one answer
    expect(calls[0].init.headers).toMatchObject({ 'x-tinfoil-model': 'gpt-oss-120b', 'x-tinfoil-max-output-tokens': '4096', 'x-tinfoil-completion-count': '1' });
    // a smaller limit of the client is kept, a larger one is not
    for (const [asked, sent] of [['100', '100'], ['999999', '4096']]) {
      calls.length = 0;
      await t.chat('tinfoil/gpt-oss-120b', { 'x-r0-enclave-host': 'router-3.tinfoil.sh', 'ehbp-encapsulated-key': 'ab', 'x-r0-max-output': asked }, new Uint8Array(8));
      expect(calls[0].init.headers['x-tinfoil-max-output-tokens']).toBe(sent);
    }
    calls.length = 0;
    expect((await t.chat('tinfoil/unknown', { 'x-r0-enclave-host': 'router-3.tinfoil.sh', 'ehbp-encapsulated-key': 'ab' }, new Uint8Array(8))).status).toBe(404);
    expect(calls).toEqual([]);
  });
});
