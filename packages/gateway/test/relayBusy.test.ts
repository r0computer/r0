// P3e: a relay 429 (per-address limit, refused before anything is opened) is retried once after a short wait.
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { inProcessFetch } from './helpers.ts';
import { setLogSink } from '../src/log.ts';
import { ohttpJson, setRelayBusyWait } from '../../attest/src/client.ts';

let f: typeof fetch, cfg: any;
beforeAll(async () => {
  setLogSink(() => {});
  setRelayBusyWait(5);
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 1000, maxBody: 1_500_000 } as any);
  f = inProcessFetch(app.handle);
  cfg = await (await f('/api/config')).json();
});

describe('P3e relay busy', () => {
  it('one 429 then success: the answer arrives, the request was sent twice', async () => {
    let n = 0;
    const flaky = (async (u: any, i?: any) => (++n === 1 ? new Response('{"error":"slow down"}', { status: 429 }) : f(u, i))) as typeof fetch;
    const r = await ohttpJson({ relayUrl: 'http://gw/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: flaky }, 'GET', '/config');
    expect(r.status).toBe(200); // opened by the gateway: the second, freshly sealed request went through
    expect(n).toBe(2);
  });
  it('two 429s: a plain message, no third try', async () => {
    let n = 0;
    const busy = (async () => { n++; return new Response('{"error":"slow down"}', { status: 429 }); }) as typeof fetch;
    await expect(ohttpJson({ relayUrl: 'http://gw/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: busy }, 'GET', '/policy/blocks')).rejects.toThrow(/Too many requests from this connection/);
    expect(n).toBe(2);
  });
});
