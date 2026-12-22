// S1c: Shielded models stay off until S1d: /config lists none unless a demo stack is started with R0_DEMO_SHIELDED=1.
import { describe, it, expect } from 'vitest';
import { createApp } from '../src/app.ts';
import { CreditIssuer } from '../src/credits.ts';
import { MockUpstream, MOCK_SHIELDED } from '../src/upstream/mock.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';

describe('S1c: Shielded models in /config', () => {
  it('lists none by default', async () => {
    expect(process.env.R0_DEMO_SHIELDED).toBeUndefined();
    expect(MOCK_SHIELDED).toEqual([]);
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 1, relayLimitPerMin: 10, maxBody: 1000 } as any);
    const cfg = (await app.handle({ method: 'GET', path: '/config', query: new URLSearchParams(), headers: {}, body: new Uint8Array(), via: 'direct' } as any)).body as any;
    const body = typeof cfg === 'string' || cfg instanceof Uint8Array ? JSON.parse(new TextDecoder().decode(typeof cfg === 'string' ? new TextEncoder().encode(cfg) : cfg)) : cfg;
    expect(body.models.length).toBeGreaterThan(0);
    expect(body.shielded).toBeUndefined();
  });
});
