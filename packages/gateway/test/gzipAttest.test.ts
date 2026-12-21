// U5: attestation answers gzipped inside the encrypted layer (on request only), GPU evidence uploaded gzipped (bounded).
import { describe, it, expect } from 'vitest';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createApp, gzipAttestation } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson, ohttpFetch, collect, relayedNras, gunzip, isGzip } from '../../attest/src/client.ts';
import { newNonce } from '../../attest/src/near.ts';

async function setup() {
  const nras: Uint8Array[] = [];
  const fetchImpl = (async (url: any, init?: any) => {
    if (String(url).includes('jwks')) return new Response(JSON.stringify({ keys: [{ kid: 'k'.repeat(2000) }] }), { status: 200 });
    if (String(url).includes('nras.attestation.nvidia.com')) { nras.push(new Uint8Array(init.body)); return new Response(JSON.stringify([['JWT', 'x'.repeat(3000)]]), { status: 200 }); }
    return fetch(url, init);
  }) as typeof fetch;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 100, maxBody: 1_500_000, fetchImpl } as any);
  const f = inProcessFetch(app.handle);
  const cfg = await (await f('/api/config')).json();
  return { o: { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, fetchImpl: f }, f, nras, model: cfg.models[0].id as string };
}

describe('gzip of attestation answers (U5)', () => {
  it('a report asked for gzipped arrives compressed and reads the same as an uncompressed one', async () => {
    const s = await setup();
    const nonce = newNonce();
    const path = `/attest/report?model=${encodeURIComponent(s.model)}&nonce=${nonce}`;
    const plain = await ohttpFetch(s.o, 'GET', path);
    expect(isGzip(plain.headers)).toBe(false); // old clients (no accept-encoding) are unchanged
    const plainBytes = await collect(plain.body);
    const z = await ohttpFetch(s.o, 'GET', path, [['accept-encoding', 'gzip']]);
    expect(isGzip(z.headers)).toBe(true);
    const zBytes = await collect(z.body);
    expect(new Uint8Array(gunzipSync(zBytes))).toEqual(plainBytes);
    expect((await ohttpJson(s.o, 'GET', path)).data).toEqual(JSON.parse(new TextDecoder().decode(plainBytes)));
  });
  it('only attestation routes, only bodies of 1 KB or more, never streams', () => {
    const req = (path: string) => ({ method: 'GET', path, query: new URLSearchParams(), headers: { 'accept-encoding': 'gzip' }, body: new Uint8Array(), via: 'ohttp' as const });
    const big = { status: 200, body: { x: 'a'.repeat(5000) } };
    expect(gzipAttestation(req('/whoami'), big)).toBe(big);
    expect(gzipAttestation(req('/credits/redeem'), big)).toBe(big);
    expect(gzipAttestation(req('/attest/report'), { status: 200, body: { x: 1 } }).headers?.['content-encoding']).toBeUndefined();
    const st = { status: 200, stream: (async function* () { yield new Uint8Array(5000); })() };
    expect(gzipAttestation(req('/attest/report'), st)).toBe(st);
    const out = gzipAttestation(req('/attest/collateral'), big);
    expect(out.headers?.['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(out.body as Uint8Array).toString())).toEqual(big.body);
  });
  it('GPU evidence goes up gzipped; NVIDIA receives the original bytes; the answer comes back readable', async () => {
    const s = await setup();
    const payload = JSON.stringify({ nonce: 'ab'.repeat(32), evidence_list: Array.from({ length: 8 }, (_, i) => ({ evidence: 'e'.repeat(8000) + i, certificate: 'c'.repeat(4000) })) });
    const r = await relayedNras(s.o, payload);
    expect(new TextDecoder().decode(s.nras[0])).toBe(payload);
    expect(r.status).toBe(200);
    expect(r.body).toEqual([['JWT', 'x'.repeat(3000)]]);
    expect((r.jwks as any).keys[0].kid).toBe('k'.repeat(2000));
  });
  it('a gzip body that expands beyond the NVIDIA limit is refused before anything is forwarded', async () => {
    const s = await setup();
    const bomb = new Uint8Array(gzipSync(new Uint8Array(2_000_000)));
    const r = await ohttpFetch(s.o, 'POST', '/attest/nras', [['content-type', 'application/json'], ['content-encoding', 'gzip']], bomb);
    expect(r.status).toBe(413);
    const bad = await ohttpFetch(s.o, 'POST', '/attest/nras', [['content-encoding', 'gzip']], new TextEncoder().encode('not gzip'));
    expect(bad.status).toBe(413);
    expect(s.nras.length).toBe(0);
  });
  it('the client refuses an answer that expands too far', async () => {
    const z = new Uint8Array(gzipSync(new Uint8Array(3_000_000)));
    await expect(gunzip(z, 1_000_000)).rejects.toThrow(/expands too far/);
    expect((await gunzip(z)).length).toBe(3_000_000);
  });
});
