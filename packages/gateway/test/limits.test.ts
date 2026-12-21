import { describe, it, expect } from 'vitest';
import { RateLimiter, Gate } from '../src/ratelimit.ts';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';

const req = (path: string, ip: string, body: Uint8Array = new Uint8Array(10), method = 'POST', q = '') => ({ method, path, query: new URLSearchParams(q), headers: {}, body, ip, via: 'direct' as const });

describe('rate limits', () => {
  it('limiter forgets idle clients (memory stays bounded)', () => {
    const l = new RateLimiter(5, 1000);
    for (let i = 0; i < 5000; i++) l.hit('ip' + i, 1, 0);
    expect(l.size).toBeGreaterThan(0);
    l.hit('late', 1, 10_000); l.prune(10_000);
    expect(l.size).toBe(1);
  });
  it('gate: at most N at once and M per minute, the rest are told "busy"', async () => {
    const g = new Gate(3, 2);
    let release!: () => void;
    const wait = new Promise<void>((r) => (release = r));
    const a = g.run(() => wait.then(() => 'a'), () => 'busy');
    const b = g.run(() => wait.then(() => 'b'), () => 'busy');
    expect(await g.run(async () => 'c', () => 'busy')).toBe('busy'); // 2 running
    release();
    expect([await a, await b]).toEqual(['a', 'b']);
    expect(await g.run(async () => 'd', () => 'busy')).toBe('d'); // 3rd start this minute
    expect(await g.run(async () => 'e', () => 'busy')).toBe('busy'); // over 3 per minute
  });
  it('/gateway (third-party relays) is limited per IP and by size; /relay too', async () => {
    setLogSink(() => {});
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 3, gatewayLimitPerMin: 4, maxBody: 1000 });
    const st = async (p: string, ip: string, b?: Uint8Array) => (await app.handle(req(p, ip, b))).status;
    for (let i = 0; i < 4; i++) expect(await st('/gateway', '10.0.0.1')).toBe(400); // undecryptable, but counted
    expect(await st('/gateway', '10.0.0.1')).toBe(429);
    expect(await st('/gateway', '10.0.0.2')).toBe(400);
    expect(await st('/gateway', '10.0.0.3', new Uint8Array(6000))).toBe(413);
    for (let i = 0; i < 3; i++) await st('/relay', '10.0.0.9');
    expect(await st('/relay', '10.0.0.9')).toBe(429);
  });
  it('attestation fetches are capped across all clients', async () => {
    const up = await MockUpstream.create(0);
    const app = createApp({ upstream: up, issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1000, attestPerMin: 2 });
    const model = up.models()[0].id;
    const get = async () => (await app.inner(req('/attest/report', '', undefined, 'GET', `model=${model}&nonce=${'ab'.repeat(32)}`))).status;
    expect(await get()).toBe(200);
    expect(await get()).toBe(200);
    expect(await get()).toBe(503);
  });
});
