// Item 125: plain RFC 9458 OHTTP at the gateway next to the chunked draft.
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys, handleOhttpPlain, PLAIN_MAX, PfsKeyError } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson, ohttpFetch, collect } from '../../attest/src/client.ts';
import { encapsulateRequest, PFS_HEADER } from '../../attest/src/ohttp.ts';
import { encodeRequest, decodeResponse } from '../../attest/src/bhttp.ts';

let f: typeof fetch, cfg: any, key: Awaited<ReturnType<typeof loadOrCreateGatewayKey>>;
beforeAll(async () => {
  setLogSink(() => {});
  key = await loadOrCreateGatewayKey();
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: key, freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_500_000 });
  f = inProcessFetch(app.handle);
  cfg = await (await f('/api/config')).json();
});

describe('plain RFC 9458 OHTTP (item 125)', () => {
  const opts = (extra: object = {}) => ({ relayUrl: 'http://gw/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f, ...extra });
  it('answers message/ohttp-req with one padded message/ohttp-res, on /relay and /gateway, with the post-quantum key too', async () => {
    for (const relayUrl of ['http://gw/api/relay', 'http://gw/api/gateway']) {
      const r = await ohttpJson(opts({ plain: true, relayUrl }), 'GET', '/keylog/head');
      expect(r.status).not.toBe(400);
    }
    const r = await ohttpFetch(opts({ plain: true }), 'GET', '/health');
    expect(r.status).toBe(200);
    expect(r.wire?.chunks.length).toBe(1);
    // padded to a size class: at least 1 KiB on the wire although the answer is tiny
    expect(r.wire!.chunks[0]).toBeGreaterThanOrEqual(1024);
    expect(r.wire?.pfs).toBeFalsy();
    // the chunked draft still works and is still forward secret
    const c = await ohttpFetch(opts(), 'GET', '/health');
    expect(c.status).toBe(200);
    expect(c.wire?.pfs).toBe(true);
  });
  it('refuses a plain request that asks for forward secrecy instead of answering without it', async () => {
    const breq = encodeRequest({ method: 'GET', scheme: 'https', authority: 'r0-gateway', path: '/health', headers: [[PFS_HEADER, ':' + btoa('x'.repeat(32)) + ':']], body: new Uint8Array() });
    const { encRequest } = await encapsulateRequest(key.config, breq, { chunked: false });
    await expect(handleOhttpPlain(key, encRequest, async () => ({ status: 200, body: {} }))).rejects.toBeInstanceOf(PfsKeyError);
    const res = await f('/api/gateway', { method: 'POST', headers: { 'content-type': 'message/ohttp-req' }, body: encRequest as any });
    expect(res.status).toBe(400);
  });
  it('a streamed answer is collected whole; one over the limit becomes a 502 inside the sealed answer', async () => {
    const breq = encodeRequest({ method: 'GET', scheme: 'https', authority: 'r0-gateway', path: '/x', headers: [], body: new Uint8Array() });
    const mk = async () => encapsulateRequest(gatewayKeys(key)[1].config, breq, { chunked: false });
    const small = await mk();
    const sealed = await handleOhttpPlain(key, small.encRequest, async () => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, stream: (async function* () { yield new TextEncoder().encode('data: a\n\n'); yield new TextEncoder().encode('data: b\n\n'); })() }));
    const m = decodeResponse(await small.ctx.open(sealed));
    expect(m.status).toBe(200);
    expect(new TextDecoder().decode(m.body)).toBe('data: a\n\ndata: b\n\n');
    const big = await mk();
    const piece = new Uint8Array(1024 * 1024);
    const sealed2 = await handleOhttpPlain(key, big.encRequest, async () => ({ status: 200, stream: (async function* () { for (let i = 0; i <= PLAIN_MAX / piece.length; i++) yield piece; })() }));
    expect(decodeResponse(await big.ctx.open(sealed2)).status).toBe(502);
  });
  it('a client refuses a chunked answer to a plain request', async () => {
    const g = (async () => new Response(new Uint8Array(64), { headers: { 'content-type': 'message/ohttp-chunked-res' } })) as unknown as typeof fetch;
    await expect(ohttpFetch(opts({ plain: true, fetchImpl: g }), 'GET', '/health')).rejects.toThrow(/to a plain OHTTP request/);
  });
});

describe('review 127', () => {
  it('a stream that fails midway is a sealed 502, not a cleartext error', async () => {
    const k = await loadOrCreateGatewayKey();
    const breq = encodeRequest({ method: 'GET', scheme: 'https', authority: 'r0-gateway', path: '/x', headers: [], body: new Uint8Array() });
    const { encRequest, ctx } = await encapsulateRequest(k.config, breq, { chunked: false });
    const sealed = await handleOhttpPlain(k, encRequest, async () => ({ status: 200, stream: (async function* () { yield new Uint8Array(10); throw new Error('upstream reset'); })() }));
    const m = decodeResponse(await ctx.open(sealed));
    expect(m.status).toBe(502);
    expect(new TextDecoder().decode(m.body)).toMatch(/stream failed/);
  });
});
