// FREE-day (owner, 2026-12-26): for 26 and 27 December (UTC) each network address may take 5 grants of 20 free
// credits a day and everyone together 50,000, set by the environment and back to 1 grant and 10,000 by itself at
// 2026-12-28T00:00:00Z. The IPv6 /64 rule and the lost-answer rule stay.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createApp, FREE_ALL_USED_UP, FREE_USED_UP } from '../src/app.ts';
import { parseFreeBoost, freeBoostFromEnv } from '../src/freeBoost.ts';
import { CreditIssuer } from '../src/credits.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { b64url } from '../../attest/src/bytes.ts';

const T0 = Date.parse('2026-12-26T15:00:00Z'), UNTIL = Date.parse('2026-12-28T00:00:00Z');
const ENV = { R0_FREE_BOOST_UNTIL: '2026-12-28T00:00:00Z', R0_FREE_BOOST_GRANTS: '5', R0_FREE_BOOST_TOTAL: '50000' };
afterEach(() => { vi.useRealTimers(); });

async function stack(boost?: { until: number; grants: number; total: number }, freeTotalPerDay?: number) {
  const issuer = await CreditIssuer.create();
  const app = createApp({ upstream: await MockUpstream.create(0), issuer, freeCreditsPerDay: 20, maxBody: 1_000_000, ...(boost ? { freeBoost: boost } : {}), ...(freeTotalPerDay ? { freeTotalPerDay } : {}) } as any);
  const body = async (n = 20) => ({ requests: (await Promise.all(Array.from({ length: n }, () => prepareToken(issuer.publicKeyBytes)))).map((p) => b64url(p.request)) });
  const ask = (ip: string, b: object) => app.handle({ method: 'POST', path: '/credits/free', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify(b)), ip, via: 'direct' }) as any;
  const claim = async (ip: string, n = 20) => ask(ip, await body(n));
  return { claim, ask, body };
}

describe('FREE-day: the environment', () => {
  it('reads a valid boost; anything missing, ended, too far ahead or out of range is no boost, with the reason', () => {
    expect(parseFreeBoost(ENV, T0)).toEqual({ boost: { until: UNTIL, grants: 5, total: 50000 } });
    expect(parseFreeBoost({}, T0)).toEqual({});
    expect(parseFreeBoost(ENV, UNTIL).why).toMatch(/ended/);
    expect(parseFreeBoost(ENV, UNTIL + 1).boost).toBeUndefined();
    expect(parseFreeBoost({ ...ENV, R0_FREE_BOOST_UNTIL: '2027-01-30T00:00:00Z' }, T0).why).toMatch(/more than 7 days/);
    expect(parseFreeBoost({ ...ENV, R0_FREE_BOOST_UNTIL: '28 Dec 2026' }, T0).why).toMatch(/UTC time/);
    for (const g of ['0', '11', '2.5', 'x', '']) expect(parseFreeBoost({ ...ENV, R0_FREE_BOOST_GRANTS: g }, T0).boost, g).toBeUndefined();
    for (const t of ['0', '100001', 'many']) expect(parseFreeBoost({ ...ENV, R0_FREE_BOOST_TOTAL: t }, T0).boost, t).toBeUndefined();
  });
  it('logs one content-free line saying whether the boost is on', () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
    const lines: any[] = [];
    expect(freeBoostFromEnv(ENV, (f) => lines.push(f))).toEqual({ freeBoost: { until: UNTIL, grants: 5, total: 50000 } });
    expect(freeBoostFromEnv({ ...ENV, R0_FREE_BOOST_GRANTS: '50' }, (f) => lines.push(f))).toEqual({});
    expect(lines).toEqual([{ event: 'free_boost', mode: 'on', count: 5, credits: 50000, reason: 'ends 2026-12-28' }, { event: 'free_boost', mode: 'off', reason: 'R0_FREE_BOOST_GRANTS must be 1 to 10' }]);
  });
});

describe('FREE-day: the free route during the boost', () => {
  it('one address: 5 grants of 20, the 6th is refused with the plain sentence; a grant is never more than 20', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
    const s = await stack({ until: UNTIL, grants: 5, total: 50000 });
    for (let i = 0; i < 5; i++) { const r = await s.claim('198.51.100.7'); expect(r.status, `grant ${i + 1}`).toBe(200); expect(r.body.responses).toHaveLength(20); expect(r.body.remaining).toBe(80 - 20 * i); }
    const six = await s.claim('198.51.100.7');
    expect(six.status).toBe(429); expect(six.body.error).toBe(FREE_USED_UP);
    expect((await s.claim('198.51.100.8', 21)).status).toBe(400);
  }, 60_000);
  it('an IPv6 /64 still counts as one address', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
    const s = await stack({ until: UNTIL, grants: 2, total: 50000 });
    expect((await s.claim('2001:db8:1:2::1')).status).toBe(200);
    expect((await s.claim('2001:db8:1:2:ffff::9')).status).toBe(200);
    expect((await s.claim('2001:db8:1:2:aaaa::3')).status).toBe(429);
    expect((await s.claim('2001:db8:1:3::1')).status).toBe(200); // another /64
  }, 60_000);
  it('the lost-answer rule: the same request asked again after the last grant gets the same signatures', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
    const s = await stack({ until: UNTIL, grants: 2, total: 50000 });
    await s.claim('198.51.100.9');
    const b = await s.body();
    const last = await s.ask('198.51.100.9', b);
    expect(last.status).toBe(200);
    const again = await s.ask('198.51.100.9', b); // the answer was lost on the way: the device asks again
    expect(again.status).toBe(200); expect(again.body.responses).toEqual(last.body.responses);
    expect((await s.claim('198.51.100.9')).status).toBe(429);
  }, 60_000);
  it('the total for everyone holds during the boost and says so plainly', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
    const s = await stack({ until: UNTIL, grants: 5, total: 60 });
    for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) expect((await s.claim(ip)).status).toBe(200);
    const r = await s.claim('198.51.100.4');
    expect(r.status).toBe(429); expect(r.body.error).toBe(FREE_ALL_USED_UP); expect(r.body.error).toMatch(/for everyone are used up/);
  }, 60_000);
  it('ends by itself at the set time, without a restart: back to 1 grant and the usual total', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const until = Date.parse('2026-12-27T12:00:00Z');
    vi.setSystemTime(Date.parse('2026-12-27T11:00:00Z'));
    const s = await stack({ until, grants: 5, total: 50000 }, 40);
    for (let i = 0; i < 3; i++) expect((await s.claim('198.51.100.20')).status).toBe(200); // 60 credits: above the usual 40 for everyone
    vi.setSystemTime(until);
    expect((await s.claim('198.51.100.20')).status).toBe(429); // the usual 20 per address, long reached
    const r = await s.claim('198.51.100.21');
    expect(r.status).toBe(429); expect(r.body.error).toBe(FREE_ALL_USED_UP); // the usual total (40) is passed already today
    vi.setSystemTime(Date.parse('2026-12-28T00:00:01Z')); // a new UTC day: 1 grant per address
    expect((await s.claim('198.51.100.22')).status).toBe(200);
    expect((await s.claim('198.51.100.22')).status).toBe(429);
  }, 60_000);
  it('without a boost nothing changes: 1 grant of 20 per address', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0);
    const s = await stack();
    expect((await s.claim('198.51.100.30')).status).toBe(200);
    expect((await s.claim('198.51.100.30')).status).toBe(429);
  }, 60_000);
});
