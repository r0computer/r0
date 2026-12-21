import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { verifyNearReport } from '../../attest/src/near.ts';
import { relayedFetcher } from '../../attest/src/dcap.ts';
import { bytesToHex } from '../../attest/src/bytes.ts';

const dir = new URL('../../attest/test/fixtures/', import.meta.url);
const report = JSON.parse(fs.readFileSync(new URL('near-qwen3.8-27b-ed25519.json', dir), 'utf8'));
const col = JSON.parse(fs.readFileSync(new URL('near-collateral.json', dir), 'utf8'));
const NONCE = report.model_attestations[0].request_nonce as string;

describe('Intel collateral through r0 (browser never contacts the PCCS)', async () => {
  setLogSink(() => {});
  let calls = 0;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_000_000,
    getCollateral: async (q) => { calls++; const c = col.collateral[bytesToHex(sha256(q))]; if (!c) throw new Error('none'); return c; } });
  const call = async (quote: string) => {
    const res = await app.inner({ method: 'POST', path: '/attest/collateral', query: new URLSearchParams(), headers: {}, body: new TextEncoder().encode(JSON.stringify({ quote })), via: 'ohttp' });
    return { status: res.status, data: res.body };
  };
  it('the real recorded NEAR quote verifies with collateral fetched through the gateway', async () => {
    const r = await verifyNearReport(report, { nonce: NONCE, model: 'Qwen/Qwen3.8-27B', fetchCollateral: relayedFetcher(call), now: col.recordedAt });
    expect(r.checks.find((c) => c.id === 'intel')?.status).toBe('pass');
  });
  it('is cached per platform (second quote from the same machine: no new fetch)', async () => {
    const before = calls;
    await relayedFetcher(call)(new Uint8Array(Buffer.from(report.model_attestations[0].intel_quote, 'hex')));
    expect(calls).toBe(before);
  });
  it('refuses malformed input and reports an unreachable service as 502', async () => {
    expect((await call('zz')).status).toBe(400);
    expect((await call('ab')).status).toBe(400);
    expect((await call('ab'.repeat(700))).status).toBe(502); // unknown platform, service fails
    await expect(relayedFetcher(call)(new Uint8Array(600))).rejects.toThrow(/quote must be hex|collateral/);
  });
});
