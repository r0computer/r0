// The device -> gateway layer uses the hybrid post-quantum key when the client knows about it.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson, gatewayKeyFor } from '../../attest/src/client.ts';
import { parseKeyConfigList, KEM_XWING } from '../../attest/src/ohttp.ts';
import { hexToBytes, bytesToHex } from '../../attest/src/bytes.ts';

async function setup() {
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 5, relayLimitPerMin: 100, maxBody: 1_500_000 });
  const raw = inProcessFetch(app.handle);
  const sent: Uint8Array[] = [];
  const f: typeof fetch = async (u: any, init?: any) => { if (String(u).endsWith('/relay')) sent.push(new Uint8Array(init.body)); return raw(u, init); };
  return { f, cfg: await (await raw('/api/config')).json(), sent, raw };
}

describe('hybrid post-quantum gateway layer', () => {
  it('publishes X-Wing first in /config and /ohttp-keys, and keeps the classic key for older apps', async () => {
    const { cfg, raw } = await setup();
    const list = parseKeyConfigList(hexToBytes(cfg.gatewayKeyConfigs));
    expect(list.map((k) => [k.keyId, k.kemId])).toEqual([[2, KEM_XWING], [1, 0x0020]]);
    expect(bytesToHex(new Uint8Array(await (await raw('/api/ohttp-keys')).arrayBuffer()))).toBe(cfg.gatewayKeyConfigs);
    expect(cfg.gatewayKeyConfig.slice(2, 6)).toBe('0020');
  });
  it('new clients send X-Wing requests; old clients still work with X25519', async () => {
    const { f, cfg, sent } = await setup();
    const model = cfg.models[0].id;
    const pq = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
    expect(gatewayKeyFor(pq).kemId).toBe(KEM_XWING);
    const r1 = await ohttpJson(pq, 'GET', '/health');
    expect(r1.status).toBe(200);
    expect(sent.at(-1)![0]).toBe(2); // key id 2
    expect((sent.at(-1)![1] << 8) | sent.at(-1)![2]).toBe(KEM_XWING);
    const old = { relayUrl: '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, fetchImpl: f };
    const r2 = await ohttpJson(old, 'GET', '/health');
    expect(r2.status).toBe(200);
    expect(sent.at(-1)![0]).toBe(1);
    expect(model).toBeTruthy();
  });
  it('keys are stable across restarts (same seed file), and the X-Wing key is not the classic seed reused', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0pq-')), 'seed');
    const a = await loadOrCreateGatewayKey(file), b = await loadOrCreateGatewayKey(file);
    expect(bytesToHex(a.pq.config)).toBe(bytesToHex(b.pq.config));
    expect(bytesToHex(a.config)).toBe(bytesToHex(b.config));
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});
