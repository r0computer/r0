import { describe, it, expect, beforeAll } from 'vitest';
import { encryptRequest } from '../../attest/src/e2ee.ts';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson, privateChat, ohttpFetch, collect } from '../../attest/src/client.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { verifyMockReport } from '../../attest/src/mock.ts';
import { newNonce } from '../../attest/src/near.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';

const logs: string[] = [];
const SECRET = 'my bank PIN is 4711 and I feel anxious';

async function setup(free = 5) {
  setLogSink((l) => logs.push(l));
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: free, relayLimitPerMin: 100, maxBody: 1_500_000 });
  const f = inProcessFetch(app.handle);
  const cfg = await (await f('/api/config')).json();
  const o = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, fetchImpl: f };
  const getCredits = async (n: number) => {
    const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(cfg.issuerKey))));
    const r = await f('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return Promise.all(pend.map((p, i) => p.finalize(b64urlDecode(j.responses[i]))));
  };
  return { app, f, cfg, o, getCredits };
}

describe('gateway end to end (demo upstream)', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { s = await setup(); });

  it('config is demo mode with models', () => {
    expect(s.cfg.mode).toBe('demo');
    expect(s.cfg.models.length).toBeGreaterThan(0);
  });

  it('attest -> encrypt -> chat through relay; logs contain no content', async () => {
    const model = s.cfg.models[0].id;
    const nonce = newNonce();
    const rep = await ohttpJson(s.o, 'GET', `/attest/report?model=${encodeURIComponent(model)}&nonce=${nonce}`);
    expect(rep.status).toBe(200);
    const v = verifyMockReport(rep.data, nonce, model);
    expect(v.state).toBe('demo');
    const credits = await s.getCredits(1);
    let text = '';
    let usage: any;
    for await (const c of privateChat(s.o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: SECRET }], credits })) {
      if (c.delta) text += c.delta;
      if (c.usage) usage = c.usage;
    }
    expect(text).toMatch(/demo mode/);
    expect(text).toMatch(/9 words/);
    expect(usage.total_tokens).toBeGreaterThan(0);
    const all = logs.join('\n');
    expect(all).not.toMatch(/PIN|4711|anxious/);
    expect(all).not.toContain('203.0.113.7');
    expect(all).toContain('chat_done');
  });

  it('a spent credit cannot be reused', async () => {
    const model = s.cfg.models[0].id;
    const v = verifyMockReport((await ohttpJson(s.o, 'GET', `/attest/report?model=${model}&nonce=${'11'.repeat(32)}`)).data, '11'.repeat(32), model);
    const credits = await s.getCredits(1);
    const run = async () => { for await (const _ of privateChat(s.o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: 'x' }], credits })) { /* */ } };
    await run();
    await expect(run()).rejects.toThrow(/already spent/);
  });

  it('gateway refuses plaintext chat bodies', async () => {
    const model = s.cfg.models[0].id;
    const r = await ohttpFetch(s.o, 'POST', '/v1/chat', [['x-r0-model', model], ['x-encryption-version', '4']], new TextEncoder().encode(JSON.stringify({ model, messages: [{ role: 'user', content: 'plain' }] })));
    expect(r.status).toBe(400);
    expect(new TextDecoder().decode(await collect(r.body))).toMatch(/end-to-end encrypted/);
  });

  it('free tier is limited per IP per day', async () => {
    const t = await setup(3);
    await t.getCredits(2);
    await expect(t.getCredits(2)).rejects.toThrow(/used up/);
  });

  it('relay rejects garbage and the gateway never gets the IP', async () => {
    const r = await s.f('/api/relay', { method: 'POST', body: new Uint8Array([1, 2, 3]) as any });
    expect(r.status).toBe(400);
    let seenIp: string | undefined = 'unset';
    s.app.routes['GET /whoami'] = async (req) => { seenIp = req.ip; return { status: 200, body: { via: req.via } }; };
    const w = await ohttpJson(s.o, 'GET', '/whoami');
    expect(w.data.via).toBe('ohttp');
    expect(seenIp).toBeUndefined();
  });
});

import { verifyEnclaveSig } from '../../attest/src/receipt.ts';
describe('enclave signature for receipts (demo)', () => {
  it('signature text binds the exact encrypted request/response bytes', async () => {
    const s = await setup();
    const model = s.cfg.models[0].id;
    const nonce = newNonce();
    const v = verifyMockReport((await ohttpJson(s.o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
    let fin: any;
    for await (const c of privateChat(s.o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: 'hello' }], credits: await s.getCredits(1) })) if (c.finish) fin = c.finish;
    expect(fin.chatId).toMatch(/^chatcmpl-demo/);
    const sig = await ohttpJson(s.o, 'GET', `/v1/signature?id=${fin.chatId}&model=${model}`);
    expect(sig.status).toBe(200);
    const core: any = { model, requestHash: fin.requestHash, responseHash: fin.responseHash, e2eeKey: v.identity!.e2eeKey!, enclaveSig: { text: sig.data.text, signature: sig.data.signature, signing_key: sig.data.signing_address, algo: 'ed25519' } };
    expect(verifyEnclaveSig(core)).toBe(true);
    expect(verifyEnclaveSig({ ...core, responseHash: '00'.repeat(32) })).toBe(false);
  });
});

describe('relay-visible size (item 57)', () => {
  it('requests of different short lengths reach the relay with the same size', async () => {
    const s = await setup();
    const sizes: number[] = [];
    const f2 = (async (url: any, init?: any) => { if (String(url).endsWith('/relay')) sizes.push((init.body as Uint8Array).length); return s.f(url, init); }) as typeof fetch;
    for (const text of ['hi', 'a longer question about something else entirely, with more words']) {
      await ohttpFetch({ ...s.o, fetchImpl: f2 }, 'POST', '/v1/attestation/report', [], new TextEncoder().encode(JSON.stringify({ model: 'demo/llama-sim', text })));
    }
    expect(sizes).toHaveLength(2);
    expect(sizes[0]).toBe(sizes[1]);
  });
});

describe('relay-visible answer chunks (item 59)', () => {
  it('a streamed answer reaches the relay in equal-size sealed chunks; the enclave signature still verifies', async () => {
    const s = await setup();
    const model = s.cfg.models[0].id;
    const sizes: number[] = [];
    const f2 = (async (url: any, init?: any) => {
      const r = await s.f(url, init);
      if (!String(url).endsWith('/relay') || !r.body) return r;
      const [a, b] = r.body.tee();
      void (async () => { const rd = b.getReader(); for (;;) { const x = await rd.read(); if (x.done) break; sizes.push(x.value.length); } })();
      return new Response(a, { status: r.status, headers: r.headers });
    }) as typeof fetch;
    const o = { ...s.o, fetchImpl: f2 };
    const nonce = newNonce();
    const v = verifyMockReport((await ohttpJson(s.o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
    let fin: any, text = '';
    for await (const c of privateChat(o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: 'tell me something longer please' }], credits: await s.getCredits(1) })) { if (c.delta) text += c.delta; if (c.finish) fin = c.finish; }
    expect(text.length).toBeGreaterThan(20);
    // sizes: [response nonce, sealed head, content pieces..., sealed end]
    const content = sizes.slice(2, -1);
    if (process.env.R0_SHOW_SIZES) console.error("relay chunk sizes", JSON.stringify(sizes));
    expect(content.length).toBeGreaterThan(0);
    expect(new Set(content).size).toBe(1);
    expect(fin.relay?.paced).toBe(true); // item 64: on by default, and the gateway says so
    expect(fin.relay?.lengthClass).toBe(true); // item 65
    // item 79: the padding this client removed = everything the gateway sent minus the enclave's own bytes
    const classTotal = content.reduce((a, b) => a + b, 0) / 532 * 512;
    expect(fin.relay?.padBytes).toBeGreaterThan(0);
    expect(fin.relay?.padBytes).toBeLessThan(classTotal);
    expect([4096, 6144, 8192, 12288, 16384, 24576, 32768, 49152, 65536, 98304, 131072, 196608, 262144, 393216, 524288].map((c) => c / 512 * 532)).toContain(content.reduce((a, b) => a + b, 0));
    const sig = await ohttpJson(s.o, 'GET', `/v1/signature?id=${fin.chatId}&model=${model}`);
    expect(verifyEnclaveSig({ model, requestHash: fin.requestHash, responseHash: fin.responseHash, e2eeKey: v.identity!.e2eeKey!, enclaveSig: { text: sig.data.text, signature: sig.data.signature, signing_key: sig.data.signing_address, algo: 'ed25519' } } as any)).toBe(true);
  });
});

describe('reasoning (item 70)', () => {
  it('reasoning deltas reach the client separately from the answer; a reasoning-only answer has no text; the signature still verifies', async () => {
    const s = await setup();
    const model = s.cfg.models[0].id;
    const go = async (q: string) => {
      const nonce = newNonce();
      const v = verifyMockReport((await ohttpJson(s.o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
      let text = '', reasoning = '', fin: any;
      for await (const c of privateChat(s.o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: q }], credits: await s.getCredits(1) })) { if (c.delta) text += c.delta; if (c.reasoning) reasoning += c.reasoning; if (c.finish) fin = c.finish; }
      const sig = await ohttpJson(s.o, 'GET', `/v1/signature?id=${fin.chatId}&model=${model}`);
      const ok = verifyEnclaveSig({ model, requestHash: fin.requestHash, responseHash: fin.responseHash, e2eeKey: v.identity!.e2eeKey!, enclaveSig: { text: sig.data.text, signature: sig.data.signature, signing_key: sig.data.signing_address, algo: 'ed25519' } } as any);
      return { text, reasoning, ok };
    };
    const a = await go('hi #reasoning');
    expect(a.reasoning).toBe('The user asks a short question. I will think about it step by step before I answer.');
    expect(a.text.length).toBeGreaterThan(0);
    expect(a.ok).toBe(true);
    const b = await go('hi #reasoning-only');
    expect(b.text).toBe('');
    expect(b.reasoning.length).toBeGreaterThan(10);
    expect(b.ok).toBe(true);
  });
});

describe('steady pace off (item 64)', () => {
  it('pace: false gets padded pieces without the pace, and the answer says it was not paced', async () => {
    const s = await setup();
    const model = s.cfg.models[0].id;
    const nonce = newNonce();
    const v = verifyMockReport((await ohttpJson(s.o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
    let fin: any, text = '';
    for await (const c of privateChat(s.o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: 'hi' }], credits: await s.getCredits(1), pace: false })) { if (c.delta) text += c.delta; if (c.finish) fin = c.finish; }
    expect(text.length).toBeGreaterThan(0);
    expect(fin.relay).toBeTruthy();
    expect(fin.relay.paced).toBeUndefined();
  });
});

describe('older clients (item 59)', () => {
  it('without x-r0-pad the answer bytes carry no padding records', async () => {
    const s = await setup();
    const model = s.cfg.models[0].id;
    const nonce = newNonce();
    const v = verifyMockReport((await ohttpJson(s.o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
    const sess = encryptRequest(v.identity!.e2eeKey!, '/v1/chat/completions', { model, messages: [{ role: 'user', content: 'hi' }], stream: true });
    const body = new TextEncoder().encode(JSON.stringify(sess.body));
    const credits = await s.getCredits(1);
    const r = await ohttpFetch(s.o, 'POST', '/v1/chat', [['x-r0-model', model], ['x-r0-credits', credits.join(',')], ...Object.entries(sess.headers)], body);
    expect(r.status).toBe(200);
    const text = new TextDecoder().decode(await collect(r.body));
    expect(text).toContain('encrypted_end');
    expect(text).not.toContain('r0-pad');
  });
});

describe('U-speed2: the pace the client asked for', () => {
  it('standard -> Standard (said in the answer), true -> Strict, false -> none; text unchanged', async () => {
    const s = await setup();
    const model = s.cfg.models[0].id;
    const one = async (pace: boolean | 'standard' | 'strict') => {
      const nonce = newNonce();
      const v = verifyMockReport((await ohttpJson(s.o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
      let fin: any, text = '';
      for await (const c of privateChat(s.o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: 'hello there' }], credits: await s.getCredits(1), pace })) { if (c.delta) text += c.delta; if (c.finish) fin = c.finish; }
      return { relay: fin.relay, text };
    };
    const std = await one('standard'), strict = await one(true), strict2 = await one('strict'), off = await one(false);
    expect(std.relay).toMatchObject({ paced: true, paceMode: 'standard', lengthClass: true });
    expect(strict.relay.paced).toBe(true); expect(strict.relay.paceMode).toBeUndefined();
    expect(strict2.relay.paced).toBe(true); expect(strict2.relay.paceMode).toBeUndefined();
    expect(off.relay.paced).toBeUndefined();
    expect(std.text).toMatch(/demo mode/); expect(std.text).toBe(off.text);
  });
});
