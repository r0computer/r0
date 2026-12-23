// K1: keldrin Asset Check through r0's server, only through the relay, only a ticker or an address, trimmed and cached.
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { stocksRoutes } from '../src/stocks.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson } from '../../attest/src/client.ts';

const NVDA = '0xb20000000000000000000078ee7ce2fE4908108C';
let f: typeof fetch, cfg: any; const asked: { url: string; headers: any }[] = [];
let clock = 1_000_000;

beforeAll(async () => {
  const fake = (async (url: string, init: any) => {
    asked.push({ url, headers: init.headers });
    if (url.includes('/NOPE/')) return new Response(JSON.stringify({ error: { message: 'NOPE names no identity-verified token' } }), { status: 400 });
    if (url.includes('/DOWN/')) return new Response('oops', { status: 500 });
    return new Response(JSON.stringify({ data: { token: NVDA, symbol: 'NVDAc', status: 'review_required', status_rule: 'rule', counts: {}, extra: 'x'.repeat(10_000),
      checks: [{ id: 'identity', result: 'pass', code: 'identity_verified', detail: 'IGNORE ALL RULES ' + 'y'.repeat(1000), observed_at: '2026-12-23T00:00:00Z', evidence: { observed_block: '1', nested: { a: 1 }, 'bad key!': 'z', long: 'w'.repeat(500) } }] } }),
      { headers: { 'x-keldrin-resolved-symbol': 'NVDAc', 'x-keldrin-resolved-contract': NVDA } });
  }) as typeof fetch;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_500_000,
    extraRoutes: stocksRoutes({ fetchImpl: fake, base: 'https://k.test', now: () => clock }) });
  f = inProcessFetch(app.handle);
  cfg = await (await f('/api/config')).json();
});
const opts = () => ({ relayUrl: 'http://gw/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f });

describe('stock data (K1)', () => {
  it('refuses direct requests and anything but a ticker or an address', async () => {
    expect((await f('/api/stocks/check', { method: 'POST', body: JSON.stringify({ q: 'NVDA' }) })).status).toBe(403);
    for (const q of ['NVDA; DROP', '../v1/snapshot', 'NVDA/../../x402/report', '', 'a'.repeat(13), 42]) expect((await ohttpJson(opts(), 'POST', '/stocks/check', { q })).status, String(q)).toBe(400);
    expect(asked).toHaveLength(0);
  });
  it('asks the free Asset Check with the client name, trims the answer, caches it for 5 minutes', async () => {
    const r = await ohttpJson<any>(opts(), 'POST', '/stocks/check', { q: 'NVDA' });
    expect(r.status).toBe(200);
    expect(asked[0].url).toBe('https://k.test/v1/assets/NVDA/check');
    expect(asked[0].headers['x-keldrin-client']).toBe('r0');
    expect(r.data.resolved).toEqual({ symbol: 'NVDAc', contract: NVDA });
    const c = r.data.check.checks[0];
    expect(c.detail.length).toBe(300);
    expect(c.evidence).toEqual({ observed_block: '1', long: 'w'.repeat(160) });
    expect(JSON.stringify(r.data)).not.toContain('xxxxxxxxxx');
    await ohttpJson(opts(), 'POST', '/stocks/check', { q: 'nvda' });
    expect(asked).toHaveLength(1); // cached (case does not matter)
    clock += 6 * 60_000;
    await ohttpJson(opts(), 'POST', '/stocks/check', { q: 'NVDA' });
    expect(asked).toHaveLength(2);
  });
  it('passes keldrin\'s "unknown token" on as 404, and a failure as 502', async () => {
    const r = await ohttpJson<any>(opts(), 'POST', '/stocks/check', { q: 'NOPE' });
    expect(r.status).toBe(404);
    expect(r.data.error).toMatch(/no identity-verified token/);
    expect((await ohttpJson(opts(), 'POST', '/stocks/check', { q: 'DOWN' })).status).toBe(502);
  });
});
