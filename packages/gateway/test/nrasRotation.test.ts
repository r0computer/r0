// U-nras: NVIDIA mints a new signing key every 20-30 minutes. A cached key set that predates the key NRAS just used
// must not fail the GPU check: the gateway refreshes on an unknown key id (throttled) and the clients ask for it.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { missingNrasKids, nrasViaGateway, verifyNrasResponse, freshNrasKeys } from '../../attest/src/nvidia.ts';

const fx = JSON.parse(fs.readFileSync(new URL('../../attest/test/fixtures/nras-qwen.json', import.meta.url), 'utf8'));
const NONCE = '2780481fb72ba95024de553ecc8842d7cf8ec14efe1b7cd7f22992bfd34de03b';
const KID = fx.jwks.keys[0].kid as string;
const OLD = { keys: [{ kid: 'nv-eat-kid-prod-older', x5c: fx.jwks.keys[0].x5c }] };

async function setup() {
  setLogSink(() => {});
  const sets = [OLD, fx.jwks];
  let jwksFetches = 0;
  const fetchImpl = (async (url: any, init?: any) => {
    const u = String(url);
    if (u.endsWith('/jwks.json')) { const s = sets[Math.min(jwksFetches++, sets.length - 1)]; return new Response(JSON.stringify(s)); }
    if (u.includes('nras.attestation.nvidia.com')) return new Response(JSON.stringify(fx.nras));
    return fetch(url, init);
  }) as typeof fetch;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 100, maxBody: 1_000_000, fetchImpl } as any);
  return { f: inProcessFetch(app.handle), fetches: () => jwksFetches };
}

afterEach(() => vi.useRealTimers());

describe('NVIDIA key rotation (U-nras)', () => {
  it('finds the key ids the tokens name that a key set lacks', () => {
    expect(missingNrasKids(fx.nras, fx.jwks)).toEqual([]);
    expect(missingNrasKids(fx.nras, OLD)).toEqual([KID]);
    expect(missingNrasKids({ error: 'x' }, OLD)).toEqual([]);
    expect(missingNrasKids([['JWT', 'not.a.jwt'], { 'GPU-0': 42 }], OLD)).toEqual([]);
  });
  it('a stale set gives a plain message, not "unreachable"', async () => {
    await expect(verifyNrasResponse(fx.nras, OLD, NONCE, fx.recordedAt)).rejects.toThrow(/not in its published key set yet/);
  });
  it('a renamed key still has to chain to the pinned NVIDIA certificate', async () => {
    const forged = { keys: [{ kid: KID, x5c: [fx.jwks.keys[0].x5c[0]] }] };
    await expect(verifyNrasResponse(fx.nras, forged, NONCE, fx.recordedAt)).rejects.toThrow(/pinned NVIDIA certificate/);
  });
  it('gateway refreshes the cached set for an unknown key id, at most every 5 s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = await setup();
    expect((await (await s.f('/api/attest/nras-jwks')).json()).keys[0].kid).toBe('nv-eat-kid-prod-older');
    // within 5 s: served from cache (a client cannot make r0 hammer NVIDIA with made-up key ids)
    expect((await (await s.f('/api/attest/nras-jwks?kid=' + KID)).json()).keys[0].kid).toBe('nv-eat-kid-prod-older');
    expect(s.fetches()).toBe(1);
    vi.setSystemTime(Date.now() + 6_000);
    expect((await (await s.f('/api/attest/nras-jwks?kid=' + KID)).json()).keys[0].kid).toBe(KID);
    expect(s.fetches()).toBe(2);
    // a known key id does not refetch
    vi.setSystemTime(Date.now() + 6_000);
    await s.f('/api/attest/nras-jwks?kid=' + KID);
    expect(s.fetches()).toBe(2);
    expect((await s.f('/api/attest/nras-jwks?kid=' + encodeURIComponent('../x y'))).status).toBe(400);
  });
  it('the old 1 h cache no longer applies: the set is refetched after 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = await setup();
    await s.f('/api/attest/nras-jwks');
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await s.f('/api/attest/nras-jwks');
    expect(s.fetches()).toBe(2);
  });
  it('the client helper asks for the missing key and then verifies', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(fx.recordedAt * 1000);
    const s = await setup();
    await s.f('/api/attest/nras-jwks'); // warm the cache with the old set
    vi.setSystemTime(fx.recordedAt * 1000 + 6_000);
    const v = await nrasViaGateway('/api', s.f)('{}', NONCE);
    expect(v.ok).toBe(true);
  });
  it('direct verifiers refetch once when a key is missing', async () => {
    let n = 0;
    const got = await freshNrasKeys(fx.nras, OLD, async () => { n++; return fx.jwks; });
    expect(got).toBe(fx.jwks); expect(n).toBe(1);
    expect(await freshNrasKeys(fx.nras, fx.jwks, async () => { n++; return OLD; })).toBe(fx.jwks);
    expect(n).toBe(1);
  });
});
