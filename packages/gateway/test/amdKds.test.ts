// AMD key service files through r0: the recorded AMD model report verifies with files fetched via the gateway route
// (AMD sees r0's server, not the user); only the exact path shapes are fetched; files are cached; failures are 502.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { kdsFetcher } from '../src/amdKds.ts';
import { verifyNearReport } from '../../attest/src/near.ts';
import { relayedAmdFetcher, KDS_BASE } from '../../attest/src/dstackSnp.ts';

const dir = new URL('../../../tests/fixtures/near-snp/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('deepseek-1214-report.json', dir), 'utf8'));
const meta = JSON.parse(fs.readFileSync(new URL('meta.json', dir), 'utf8'));
const files: Record<string, Buffer> = {
  'Turin/f1a074e894fc1867?fmcSPL=1&blSPL=3&teeSPL=3&snpSPL=8&ucodeSPL=118': fs.readFileSync(new URL('vcek.der', dir)),
  'Turin/cert_chain': fs.readFileSync(new URL('chain.pem', dir)),
  'Turin/crl': fs.readFileSync(new URL('crl.der', dir)),
};

describe('AMD key service through r0', async () => {
  setLogSink(() => {});
  const asked: string[] = [];
  let down = false;
  const fakeAmd = (async (url: string) => {
    asked.push(url);
    if (down) throw new Error('offline');
    const f = files[url.slice(KDS_BASE.length)];
    return f ? new Response(new Uint8Array(f), { status: 200 }) : new Response('no', { status: 404 });
  }) as unknown as typeof fetch;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_000_000,
    amdKds: kdsFetcher(fakeAmd) });
  const call = async (pathAndQuery: string) => {
    const u = new URL('http://x' + pathAndQuery);
    const res = await app.inner({ method: 'GET', path: u.pathname, query: u.searchParams, headers: {}, body: new Uint8Array(), via: 'ohttp' });
    return { status: res.status, data: res.body };
  };
  it('the recorded AMD model report verifies with files fetched through the gateway', async () => {
    const v = await verifyNearReport(report, { nonce: meta.nonce, model: meta.model, now: Math.floor(Date.parse(meta.capturedAt) / 1000), fetchAmd: relayedAmdFetcher(call), fetchCollateral: async () => { throw new Error('none'); } });
    expect(v.checks.find((c) => c.id === 'amd')?.status).toBe('pass');
    expect(asked.every((u) => u.startsWith(KDS_BASE))).toBe(true);
  });
  it('caches: a second check asks AMD nothing new', async () => {
    const n = asked.length;
    await relayedAmdFetcher(call)('Turin/crl');
    expect(asked.length).toBe(n);
  });
  it('refuses any other path, and reports AMD unreachable as 502', async () => {
    for (const bad of ['../etc', 'Turin/crl&x=1', 'https://evil.test/x', 'Turin/zz?fmcSPL=1&blSPL=3&teeSPL=3&snpSPL=8&ucodeSPL=118', ''])
      expect((await call(`/attest/amd?path=${encodeURIComponent(bad)}`)).status, bad).toBe(400);
    down = true;
    expect((await call(`/attest/amd?path=${encodeURIComponent('Genoa/crl')}`)).status).toBe(502);
    await expect(relayedAmdFetcher(call)('Genoa/crl')).rejects.toThrow(/AMD key service/);
  });
});

describe('AMD key service refusals (P1d: a 429 made listed AMD models vanish)', () => {
  const VCEK = 'Turin/f1a074e894fc1867?fmcSPL=1&blSPL=3&teeSPL=3&snpSPL=8&ucodeSPL=118';
  const setup = (dir?: string) => {
    let t = 1_000_000_000_000, status = 200, n = 0;
    const f = (async () => { n++; return status === 200 ? new Response(new Uint8Array([1, 2, 3]), { status: 200 }) : new Response('slow down', { status }); }) as unknown as typeof fetch;
    return { k: kdsFetcher(f, () => t, dir), tick: (ms: number) => { t += ms; }, set: (s: number) => { status = s; }, asked: () => n };
  };
  it('serves an expired file when AMD refuses, and pauses a minute after a 429', async () => {
    const s = setup();
    await s.k('Turin/crl');
    s.tick(2 * 3600_000); s.set(429);
    expect(await s.k('Turin/crl')).toEqual(new Uint8Array([1, 2, 3]));
    const n = s.asked();
    await expect(s.k('Genoa/crl')).rejects.toThrow(/AMD key service unavailable \(rate limited/);
    expect(s.asked()).toBe(n); // paused: AMD is not asked again
    s.tick(61_000);
    await expect(s.k('Genoa/crl')).rejects.toThrow(/AMD key service unavailable \(it returned 429\)/);
  });
  it('never serves a file older than 30 days', async () => {
    const s = setup();
    await s.k('Turin/cert_chain');
    s.tick(31 * 24 * 3600_000); s.set(503);
    await expect(s.k('Turin/cert_chain')).rejects.toThrow(/unavailable/);
  });
  it('keeps files on disk, so a restart asks AMD nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-kds-'));
    const a = setup(dir);
    await a.k(VCEK);
    const b = setup(dir);
    expect(await b.k(VCEK)).toEqual(new Uint8Array([1, 2, 3]));
    expect(b.asked()).toBe(0);
    fs.writeFileSync(path.join(dir, 'index.json'), '{"../../etc/passwd": 1}');
    const c = setup(dir);
    await c.k(VCEK);
    expect(c.asked()).toBe(1);
  });
});
