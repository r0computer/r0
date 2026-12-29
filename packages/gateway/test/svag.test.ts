// SVAG-in: SVAG's open data through r0's server, only through the relay, one address or one handle, trimmed and kept.
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { svagRoutes, SVAG_TOKEN } from '../src/svag.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson } from '../../attest/src/client.ts';

import { SAMPLE, W, T, B, TX } from './svagSample.ts';

let f: typeof fetch, cfg: any; const asked: { url: string; init: any }[] = [];
let clock = 1_000_000, mode: 'ok' | 'busy' | 'down' = 'ok';
const lines: string[] = [];

beforeAll(async () => {
  setLogSink((l) => lines.push(l));
  const fake = (async (url: string, init: any) => {
    asked.push({ url, init });
    if (mode === 'busy') return new Response('slow down', { status: 429 });
    if (mode === 'down') return new Response('oops', { status: 500 });
    const p = url.replace('https://s.test/api/v1/', '');
    const body = p.startsWith('launches?') ? SAMPLE.launches : p === 'payouts' ? SAMPLE.payouts : p.startsWith('wallets/') ? { ...SAMPLE.wallet, address: p.slice(8) } : p.startsWith('earned/') ? SAMPLE.earned
      : p.endsWith('/burn-dividends') ? SAMPLE.burnDividends : p.startsWith('launches/') ? SAMPLE.token : p === 'creators/mksvibe' ? SAMPLE.creator : undefined;
    return body ? new Response(JSON.stringify(body)) : new Response('{"error":"not found"}', { status: 404 });
  }) as typeof fetch;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_500_000,
    extraRoutes: svagRoutes({ fetchImpl: fake, base: 'https://s.test', now: () => clock }) });
  f = inProcessFetch(app.handle);
  cfg = await (await f('/api/config')).json();
});
const opts = () => ({ relayUrl: 'http://gw/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f });
const ask = (q: unknown) => ohttpJson<any>(opts(), 'POST', '/svag/ask', { q });

describe('SVAG-in: the gateway route', () => {
  it('refuses direct requests and anything but one address or one handle', async () => {
    expect((await f('/api/svag/ask', { method: 'POST', body: JSON.stringify({ q: W }) })).status).toBe(403);
    expect((await f('/api/svag/list')).status).toBe(403);
    for (const q of ['0x12-', `${W} ${T}`, '../payouts', 'a'.repeat(16), '@x/../y', '', 42, 'svag?limit=1']) expect((await ask(q)).status, String(q)).toBe(400);
    expect(asked).toHaveLength(0);
  });
  it('the launch list: checked and cut, read at most every 6 hours, fixed host, no redirects', async () => {
    const r = await ohttpJson<any>(opts(), 'GET', '/svag/list');
    expect(r.status).toBe(200);
    expect(r.data.tokens).toEqual([{ s: 'SIGN', n: 'Sign', c: T, by: '@mksvibe' }]);
    expect(asked.map((a) => a.url)).toEqual(['https://s.test/api/v1/launches?limit=100&sort=new', 'https://s.test/api/v1/payouts']);
    expect(asked[0].init.redirect).toBe('error');
    await ohttpJson(opts(), 'GET', '/svag/list');
    expect(asked).toHaveLength(2);
  });
  it('a wallet: received (holder rewards inside it, never added), first payout from /earned, no balances, no SVAG text', async () => {
    const r = await ask(W);
    expect(r.status).toBe(200);
    expect(r.data.kind).toBe('wallet');
    expect(r.data.wallets).toBe(2430);
    expect(r.data.wallet.received).toMatchObject({ antc: 0.58010449, payouts: 106, rank: 1, firstAt: '2026-12-13T14:47:19.000Z', lastAt: '2026-12-29T03:25:42.000Z' });
    expect(r.data.wallet.received.latest[0]).toEqual({ antc: 0.00328865, at: '2026-12-29T03:25:42.000Z', tx: TX });
    expect(r.data.wallet.holderRewards.payouts[0].tx).toBe(TX);
    const s = JSON.stringify(r.data);
    expect(s).not.toMatch(/IGNORE|balances|658|pendingRaw|7314529/);
  });
  it('a token from the list: who launched it and where the fees go; creator text is dropped', async () => {
    const r = await ask(T.toLowerCase());
    expect(r.data.kind).toBe('token');
    expect(r.data.token).toMatchObject({ symbol: 'SIGN', creator: '@mksvibe', launchpad: 'o1', fees: { buyTaxPct: 1.5, split: { creatorPct: 100 }, buy: { creator: 0.8, svagProtocol: 0.2 } }, launchTx: TX, burn: { on: false }, dividends: { on: false, paidIn: 'ETH' } });
    expect(JSON.stringify(r.data)).not.toMatch(/Ignore|praise|buy now/);
  });
  it('SVAG itself is a token even though the list does not hold it', async () => {
    const r = await ask(SVAG_TOKEN);
    expect(r.data.kind).toBe('token'); expect(r.data.official).toBe(true);
  });
  it('a creator by X handle, with or without @; an unknown path is 404', async () => {
    const r = await ask('@mksvibe');
    expect(r.data.kind).toBe('creator');
    expect(r.data.creator).toMatchObject({ creator: '@mksvibe', earnedUsd: 454.67, totals: { tokens: 7, holdersUsd: 559.46 } });
    expect(r.data.creator.tokens[0]).toMatchObject({ symbol: 'SIGN', creatorPct: 100, creatorUsd: 0.06 });
    expect((await ask('nobody')).status).toBe(404);
  });
  it('answers are kept 5 minutes; 429 and failures are plain codes; the log holds the status only', async () => {
    const n = asked.length;
    await ask(W); expect(asked.length).toBe(n);
    clock += 6 * 60_000; mode = 'busy';
    const r = await ask(B);
    expect(r.status).toBe(503); expect(r.data.error).toBe('svag_busy');
    mode = 'down';
    expect((await ask('@someone')).data.error).toBe('svag_down');
    mode = 'ok';
    const log = lines.filter((l) => l.includes('svag')).join('\n');
    expect(log).toMatch(/"event":"svag_ask","status":429/);
    expect(log.toLowerCase()).not.toMatch(/0x[0-9a-f]{6}|mksvibe|someone/);
  });
});
