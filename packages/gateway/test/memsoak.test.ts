// SA-memsoak: per-address counters under many one-off addresses (a soak on a local gateway found the day-long free
// tier table growing without bound and each request scanning it once it passed 100,000 addresses).
import { describe, it, expect, vi } from 'vitest';
import { RateLimiter } from '../src/ratelimit.ts';
import { CreditIssuer } from '../src/credits.ts';
import { createApp, FREE_USED_UP } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url } from '../../attest/src/bytes.ts';

const DAY = 24 * 3600_000;

describe('SA-memsoak: RateLimiter', () => {
  it('a full table refuses new keys, known keys keep counting, room comes back as entries expire', () => {
    const l = new RateLimiter(5, 60_000, 100), t = Date.parse('2026-12-24T10:00:00Z');
    for (let i = 0; i < 100; i++) expect(l.hit('k' + i, 1, t)).toBe(4);
    expect(l.full('new', t)).toBe(true);
    expect(l.hit('new', 1, t)).toBe(-1);
    expect(l.size).toBe(100);
    expect(l.full('k1', t)).toBe(false);
    expect(l.hit('k1', 1, t)).toBe(3);
    expect(l.full('new', t + 61_000)).toBe(false); // the minute passed: swept
    expect(l.hit('new', 1, t + 61_000)).toBe(4);
  });

  it('a big table is swept at most once a second, not on every hit', () => {
    const l = new RateLimiter(20, DAY, 1000), t = Date.parse('2026-12-24T10:00:00Z');
    const spy = vi.spyOn(l, 'prune');
    for (let i = 0; i < 999; i++) l.hit('a' + i, 1, t);
    spy.mockClear();
    for (let i = 0; i < 500; i++) l.hit('a' + (i % 999), 1, t + 10);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
    for (let i = 0; i < 500; i++) l.hit('a' + (i % 999), 1, t + 1500);
    expect(spy.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('give hands back counted hits and drops an empty entry', () => {
    const l = new RateLimiter(20, DAY);
    expect(l.hit('x', 20)).toBe(0);
    l.give('x', 15);
    expect(l.remaining('x')).toBe(15);
    l.give('x', 99);
    expect(l.size).toBe(0);
    l.give('never', 3); // unknown key: nothing
    expect(l.size).toBe(0);
  });

  it('200,000 one-off day-long keys stay fast (the soak: 241 ms per request at 150,000 before)', () => {
    const l = new RateLimiter(20, DAY), t = Date.parse('2026-12-24T10:00:00Z');
    for (let i = 0; i < 200_000; i++) l.hit('2001:db8:' + i, 20, t);
    const s = performance.now();
    let refused = 0;
    for (let i = 0; i < 2000; i++) if (l.hit('2001:db9:' + i, 20, t + 5) < 0) refused++;
    expect(refused).toBe(2000);
    expect(l.size).toBe(200_000);
    expect(performance.now() - s).toBeLessThan(500); // was a scan of the whole table per hit
  }, 60_000);
});

describe('SA-memsoak: free credits', () => {
  it('a junk claim does not use up the address (nor fill the table); a real one after it still gets 20', async () => {
    const issuer = await CreditIssuer.create();
    const app = createApp({ upstream: await MockUpstream.create(0), issuer, freeCreditsPerDay: 20, maxBody: 1_000_000 } as any);
    const post = (ip: string, body: unknown) => app.handle({ method: 'POST', path: '/credits/free', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), ip, via: 'direct' }) as any;
    for (let i = 0; i < 3; i++) expect((await post('198.51.100.9', { requests: Array.from({ length: 20 }, (_, j) => 'junk' + i + j) })).status).toBe(400);
    const pend = await Promise.all(Array.from({ length: 20 }, () => prepareToken(issuer.publicKeyBytes)));
    const r = await post('198.51.100.9', { requests: pend.map((p) => b64url(p.request)) });
    expect(r.status).toBe(200); expect(r.body.remaining).toBe(0);
    const pend2 = await Promise.all(Array.from({ length: 1 }, () => prepareToken(issuer.publicKeyBytes)));
    const r2 = await post('198.51.100.9', { requests: pend2.map((p) => b64url(p.request)) });
    expect(r2.status).toBe(429); expect(r2.body.error).toBe(FREE_USED_UP);
  }, 30_000);
});

describe('SA-sharedip: refusals say the count is per network address', () => {
  it('the free-credit and trial texts name shared addresses and keep the prefixes clients match', async () => {
    const { TRIAL_USED_UP_GW } = await import('../src/shieldedTrial.ts');
    for (const t of [FREE_USED_UP, TRIAL_USED_UP_GW]) {
      expect(t).toMatch(/counted per network address/);
      expect(t).toMatch(/phone networks, offices and VPNs/);
      expect(t).toMatch(/00:00 UTC/);
    }
    expect(FREE_USED_UP).toMatch(/^Today's free credits are used up\./); // SDK, CLI and r0 code match this start
    expect(TRIAL_USED_UP_GW).toMatch(/^Today's free Shielded messages are used up\./);
  });
});
