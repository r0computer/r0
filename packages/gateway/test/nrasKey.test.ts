// Item 73: NVIDIA's attestation service may start requiring an API key. The gateway sends one when configured and
// turns a refusal into a specific message; the clients show exactly that.
import { describe, it, expect } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { nrasRefusal, nrasViaGateway, NRAS_KEY_REQUIRED } from '../../attest/src/nvidia.ts';

async function setup(nras: (init: any) => Response, key?: string) {
  const logs: string[] = [];
  setLogSink((l) => logs.push(l));
  const seen: any[] = [];
  const fetchImpl = (async (url: any, init?: any) => {
    if (String(url).includes('nras.attestation.nvidia.com')) { seen.push(init); return nras(init); }
    return fetch(url, init);
  }) as typeof fetch;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 100, maxBody: 1_000_000, fetchImpl, nrasApiKey: () => key } as any);
  return { f: inProcessFetch(app.handle), seen, logs };
}

describe('NRAS API key (item 73)', () => {
  it('without a key, a 401 becomes a specific 503 the clients explain; the log has no key', async () => {
    const s = await setup(() => new Response('{"message":"unauthorized"}', { status: 401 }));
    const r = await s.f('/api/attest/nras', { method: 'POST', body: '{}' });
    expect(r.status).toBe(503);
    const j = await r.json();
    expect(j).toEqual({ error: NRAS_KEY_REQUIRED, code: 'nras-key-required' });
    expect(s.seen[0].headers.authorization).toBeUndefined();
    expect(s.logs.some((l) => l.includes('"event":"nras_refused"') && l.includes('no key'))).toBe(true);
    await expect(nrasViaGateway('/api', s.f)('{}', 'ab'.repeat(32))).rejects.toThrow(NRAS_KEY_REQUIRED);
  });
  it('with a key, it is sent as a bearer token and never logged; a rejected key is its own message', async () => {
    const s = await setup(() => new Response('', { status: 403 }), 'nvapi-SECRET-123');
    const r = await s.f('/api/attest/nras', { method: 'POST', body: '{}' });
    expect(s.seen[0].headers.authorization).toBe('Bearer nvapi-SECRET-123');
    expect((await r.json()).code).toBe('nras-key-rejected');
    expect(s.logs.join('\n')).not.toContain('SECRET');
    expect(nrasRefusal(503, { code: 'nras-key-rejected' })?.message).toMatch(/refused r0: it did not accept r0's API key/);
  });
  it('other failures stay generic', () => {
    expect(nrasRefusal(500, { error: 'x' })).toBeUndefined();
    expect(nrasRefusal(401, undefined)?.message).toBe(NRAS_KEY_REQUIRED);
  });
});

describe('NRAS answers other than a key refusal (item 74a)', () => {
  it('a 4xx rejection goes to the verifier and fails the GPU check; 5xx is "could not check"', async () => {
    const { nrasAnswer, verifyNrasResponse } = await import('../../attest/src/nvidia.ts');
    const body = { error: 'invalid evidence' };
    expect(nrasAnswer(400, body)).toBe(body);
    expect(nrasAnswer(422, undefined)).toBeNull();
    expect((await verifyNrasResponse(nrasAnswer(400, body), { keys: [] }, 'ab'.repeat(32))).ok).toBe(false);
    expect(() => nrasAnswer(503, { error: 'x' })).toThrow(/unavailable/);
    expect(() => nrasAnswer(403, undefined)).toThrow(NRAS_KEY_REQUIRED);
    expect(nrasAnswer(200, body)).toBe(body);
  });
  it('through the gateway helper, a 400 is a failed verdict, not a thrown warning', async () => {
    const f = (async (u: string) => u.endsWith('jwks') ? new Response('{"keys":[]}') : new Response('{"error":"bad"}', { status: 400 })) as typeof fetch;
    const v = await nrasViaGateway('/api', f)('{}', 'ab'.repeat(32));
    expect(v.ok).toBe(false);
  });
});

describe("the gateway's own GPU check (U-nraskey)", () => {
  it('sends the key when one is set and turns a refusal into NVIDIA\'s reason; without a key it says none is set', async () => {
    const { directNras } = await import('../src/fullCheck.ts');
    const { NRAS_KEY_REJECTED } = await import('../../attest/src/nvidia.ts');
    const seen: any[] = [];
    const f = (status: number) => (async (url: any, init?: any) => { if (String(url).includes('/attest/gpu')) { seen.push(init); return new Response('{"message":"unauthorized"}', { status }); } return new Response('{"keys":[]}'); }) as typeof fetch;
    await expect(directNras(f(401))('{}', 'ab'.repeat(32))).rejects.toThrow(NRAS_KEY_REQUIRED);
    expect(seen[0].headers.authorization).toBeUndefined();
    await expect(directNras(f(403), () => 'nvapi-SECRET-9')('{}', 'ab'.repeat(32))).rejects.toThrow(NRAS_KEY_REJECTED);
    expect(seen[1].headers.authorization).toBe('Bearer nvapi-SECRET-9');
    const down = await directNras(f(503), () => undefined)('{}', 'ab'.repeat(32)).then(() => 'answered', (e) => String(e.message));
    expect(down).not.toMatch(/refused/); // NVIDIA down is not a refusal
  });
});

describe('NVIDIA refuses the key set (U-nraskey)', () => {
  async function jwksSetup(jwks: (init: any) => Response, key?: string) {
    const logs: string[] = [];
    setLogSink((l) => logs.push(l));
    const seen: any[] = [];
    const fetchImpl = (async (url: any, init?: any) => {
      if (String(url).includes('jwks')) { seen.push(init); return jwks(init); }
      if (String(url).includes('nras.attestation.nvidia.com')) return new Response('[["JWT","x"],{}]', { status: 200 });
      return fetch(url, init);
    }) as typeof fetch;
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 100, maxBody: 1_000_000, fetchImpl, nrasApiKey: () => key } as any);
    return { f: inProcessFetch(app.handle), seen, logs };
  }
  it('a 401 on the key set is "refused r0" at the gateway and in the client, never a failed signature', async () => {
    const s = await jwksSetup(() => new Response('{"message":"unauthorized"}', { status: 401 }));
    const r = await s.f('/api/attest/nras-jwks');
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe('nras-key-required');
    expect(s.logs.some((l) => l.includes('"event":"nras_refused"') && l.includes('jwks'))).toBe(true);
    await expect(nrasViaGateway('/api', s.f)('{}', 'ab'.repeat(32))).rejects.toThrow(NRAS_KEY_REQUIRED);
  });
  it('with a key, the key set is asked for with it (never logged); a 403 is "did not accept r0\'s API key"', async () => {
    const s = await jwksSetup(() => new Response('', { status: 403 }), 'nvapi-SECRET-9');
    const r = await s.f('/api/attest/nras-jwks');
    expect(s.seen[0].headers.authorization).toBe('Bearer nvapi-SECRET-9');
    expect((await r.json()).code).toBe('nras-key-rejected');
    expect(s.logs.join('\n')).not.toContain('SECRET');
  });
  it('a refusal while a usable cached set exists serves the cache', async () => {
    let n = 0;
    const s = await jwksSetup(() => (n++ === 0 ? new Response('{"keys":[{"kid":"a"}]}', { status: 200 }) : new Response('', { status: 401 })));
    expect((await s.f('/api/attest/nras-jwks')).status).toBe(200);
    expect((await s.f('/api/attest/nras-jwks?kid=a')).status).toBe(200);
  });
  it('the gateway\'s own GPU check and the key-set helper', async () => {
    const { directNras } = await import('../src/fullCheck.ts');
    const { nrasKeysAnswer } = await import('../../attest/src/nvidia.ts');
    const f = (async (url: any) => (String(url).includes('jwks') ? new Response('{}', { status: 401 }) : new Response('[["JWT","x"],{}]', { status: 200 }))) as typeof fetch;
    await expect(directNras(f)('{}', 'ab'.repeat(32))).rejects.toThrow(NRAS_KEY_REQUIRED);
    await expect(directNras(f, () => 'k')('{}', 'ab'.repeat(32))).rejects.toThrow(/did not accept r0's API key/);
    expect(() => nrasKeysAnswer(500, undefined)).toThrow(/key set unavailable \(500\)/);
    expect(() => nrasKeysAnswer(200, { nope: 1 })).toThrow(/key set unavailable/);
    expect(nrasKeysAnswer(200, { keys: [] })).toEqual({ keys: [] });
  });
});
