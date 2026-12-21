import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KeyRing } from '../src/keyRing.ts';
import { createApp } from '../src/app.ts';
import { CreditIssuer } from '../src/credits.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { ohttpJson, OhttpKeyRejected } from '../../attest/src/client.ts';
import { KEM_XWING } from '../../attest/src/ohttp.ts';
import { bytesToHex } from '../../attest/src/bytes.ts';
import { parseExtKeyConfigList, serializeExtKeyConfigList } from '../../attest/src/ohttpExt.ts';
import { inProcessFetch } from './helpers.ts';

const DAY = 24 * 3600_000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'r0-ring-'));
beforeAll(() => setLogSink(() => {}));

describe('rotating relay keys', () => {
  it('offers one fresh pair, accepts the old pair for the grace period, then deletes its seed', async () => {
    let t = Date.parse('2026-12-19T00:00:00Z');
    const logged: string[] = [];
    const file = path.join(tmp(), 'ohttp-keys.json');
    const ring = await KeyRing.open(file, { now: () => t, periodMs: 7 * DAY, graceMs: DAY, onNew: (k) => logged.push(bytesToHex(k.config)) });
    const first = ring.current();
    expect(first.map((k) => k.kemId)).toEqual([KEM_XWING, 0x20]);
    expect(first.map((k) => k.keyId)).toEqual([16, 17]);
    expect(logged).toEqual(first.map((k) => bytesToHex(k.config))); // logged before offered
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    t += 7 * DAY; await ring.rotate();
    const second = ring.current();
    expect(second.map((k) => k.keyId)).toEqual([18, 19]);
    expect(ring.accepted().map((k) => k.keyId).sort()).toEqual([16, 17, 18, 19]);
    expect(ring.info().map((i) => i.id)).toEqual([18, 19]);
    expect(ring.info()[0]).toMatchObject({ kem: 'xwing', notBefore: '2026-12-26T00:00:00.000Z', currentUntil: '2027-01-02T00:00:00.000Z', expires: '2027-01-03T00:00:00.000Z' });

    t += DAY; await ring.rotate();
    expect(ring.accepted().map((k) => k.keyId).sort()).toEqual([18, 19]);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(onDisk.keys.map((k: any) => k.id)).toEqual([18, 19]); // the expired seeds are gone from disk
    expect(logged).toHaveLength(4);

    // a restart keeps the same keys and does not make new ones early
    const again = await KeyRing.open(file, { now: () => t, periodMs: 7 * DAY, graceMs: DAY, onNew: () => { throw new Error('no new key expected'); } });
    expect(again.current().map((k) => bytesToHex(k.config))).toEqual(ring.current().map((k) => bytesToHex(k.config)));
  });

  it('accepts the keys from before rotation for one grace period, then deletes their seed file', async () => {
    let t = Date.parse('2026-12-19T00:00:00Z');
    const dir = tmp();
    const legacy = path.join(dir, 'gateway-ohttp.seed');
    const old = await loadOrCreateGatewayKey(legacy);
    const ring = await KeyRing.open(path.join(dir, 'ohttp-keys.json'), { now: () => t, periodMs: 7 * DAY, graceMs: DAY, legacySeedFile: legacy });
    const oldConfigs = gatewayKeys(old).map((k) => bytesToHex(k.config));
    expect(ring.accepted().map((k) => bytesToHex(k.config))).toEqual(expect.arrayContaining(oldConfigs)); // same keys, re-derived
    expect(ring.current().map((k) => k.keyId)).toEqual([16, 17]); // no longer offered
    t += DAY; await ring.rotate();
    expect(ring.accepted().map((k) => k.keyId).sort()).toEqual([16, 17]);
    expect(fs.existsSync(legacy)).toBe(false);
  });

  it('a failed save is retried on the next tick, so expired seeds leave the disk (review 97a)', async () => {
    let t = Date.parse('2026-12-19T00:00:00Z');
    const file = path.join(tmp(), 'ohttp-keys.json');
    const ring = await KeyRing.open(file, { now: () => t, periodMs: DAY, graceMs: 3600_000 });
    t += DAY; await ring.rotate(); // second pair
    const save = (ring as any).save.bind(ring);
    let fail = true;
    (ring as any).save = () => { if (fail) throw new Error('ENOSPC'); save(); };
    t += 3600_000; await ring.rotate(); // first pair expires, the save fails
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).keys).toHaveLength(4); // still on disk
    fail = false;
    t += 60_000; await ring.rotate(); // nothing changed, but the earlier save is retried
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).keys.map((k: any) => k.id)).toEqual([18, 19]);
  });

  it('key ids wrap around without reusing one still in use', async () => {
    let t = 0;
    const ring = await KeyRing.open(path.join(tmp(), 'k.json'), { now: () => t, periodMs: 10, graceMs: 15 });
    const seen: number[][] = [];
    for (let i = 0; i < 150; i++) { t += 10; await ring.rotate(); const ids = ring.accepted().map((k) => k.keyId); expect(new Set(ids).size).toBe(ids.length); seen.push(ids); }
    expect(Math.min(...seen.flat())).toBe(16);
    expect(Math.max(...seen.flat())).toBe(255);
  }, 20_000); // 150 key generations: about 5 s on a busy 4-core machine

  it('a client with an expired key gets the RFC 9458 problem, reloads the configuration and retries once', async () => {
    let t = Date.parse('2026-12-19T00:00:00Z');
    const ring = await KeyRing.open(path.join(tmp(), 'k.json'), { now: () => t, periodMs: DAY, graceMs: 3600_000 });
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), keyRing: ring, freeCreditsPerDay: 1, relayLimitPerMin: 100, maxBody: 100_000 } as any);
    const f = inProcessFetch(app.handle, 'ring-user');
    const cfg = async () => (await f('http://x/api/config')).json() as Promise<any>;
    const c1 = await cfg();
    expect(c1.gatewayKeys.map((k: any) => k.id)).toEqual([16, 17]);
    const stale = { relayUrl: 'http://x/api/relay', gatewayKeyConfig: c1.gatewayKeyConfig, gatewayKeyConfigs: c1.gatewayKeyConfigs, fetchImpl: f, now: () => t };
    expect((await ohttpJson(stale, 'GET', '/health')).status).toBe(200);

    t += 2 * DAY; await ring.rotate(); // first pair is past its grace period
    await expect(ohttpJson({ ...stale }, 'GET', '/health')).rejects.toBeInstanceOf(OhttpKeyRejected);
    let reloads = 0;
    const healing = { ...stale, onKeyRejected: async () => { reloads++; return cfg(); } };
    expect((await ohttpJson(healing, 'GET', '/health')).status).toBe(200);
    expect(reloads).toBe(1);
    expect(healing.gatewayKeyConfigs).toBe((await cfg()).gatewayKeyConfigs); // later requests use the new key directly
    expect((await ohttpJson(healing, 'GET', '/health')).status).toBe(200);
    expect(reloads).toBe(1);
  });
});

describe('key lifetimes in the standard binary form (item 85)', () => {
  it('/config and /ohttp-keys-ext carry the same lifetimes as gatewayKeys; clients reload before using an expired key', async () => {
    let t = Date.parse('2026-12-19T00:00:00Z');
    const ring = await KeyRing.open(path.join(tmp(), 'k.json'), { now: () => t, periodMs: DAY, graceMs: 3600_000 });
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), keyRing: ring, freeCreditsPerDay: 1, relayLimitPerMin: 100, maxBody: 100_000 } as any);
    const f = inProcessFetch(app.handle, 'ext-user');
    const cfg = async () => (await f('http://x/api/config')).json() as Promise<any>;
    const c1 = await cfg();
    const r = await f('http://x/api/ohttp-keys-ext');
    expect(r.headers.get('content-type')).toBe('application/ohttp-keys-ext-00');
    const body = new Uint8Array(await r.arrayBuffer());
    expect(bytesToHex(body)).toBe(c1.gatewayKeysExt);
    const list = parseExtKeyConfigList(body);
    expect(list.map((k) => k.config.keyId)).toEqual(c1.gatewayKeys.map((k: any) => k.id));
    for (const [i, k] of list.entries()) {
      expect(k.notBefore! * 1000).toBe(Date.parse(c1.gatewayKeys[i].notBefore));
      expect(k.expiration! * 1000).toBe(Date.parse(c1.gatewayKeys[i].expires));
    }
    // A client whose clock says the key it holds has expired reloads the configuration first (nothing is sent with it).
    let reloads = 0, sent = 0;
    const counting = (async (u: any, i?: any) => { if (String(u).endsWith('/relay')) sent++; return f(u, i); }) as typeof fetch;
    t += DAY + 2 * 3600_000; await ring.rotate(); // an hour past the first pair's lifetime
    const o = { relayUrl: 'http://x/api/relay', gatewayKeyConfig: c1.gatewayKeyConfig, gatewayKeyConfigs: c1.gatewayKeyConfigs, gatewayKeysExt: c1.gatewayKeysExt, fetchImpl: counting, now: () => t, onKeyRejected: async () => { reloads++; return cfg(); } };
    expect((await ohttpJson(o, 'GET', '/health')).status).toBe(200);
    expect(reloads).toBe(1);
    expect(sent).toBe(1); // the stale key never went out
    // Without a way to reload, it stops before sending.
    const stuck = { ...o, gatewayKeyConfigs: c1.gatewayKeyConfigs, gatewayKeysExt: c1.gatewayKeysExt, onKeyRejected: undefined };
    await expect(ohttpJson(stuck, 'GET', '/health')).rejects.toThrow(/expired at .* nothing was sent/);
    expect(sent).toBe(1);
    // A key missing from the lifetimes list is not used.
    const other = { ...o, gatewayKeysExt: bytesToHex(serializeExtKeyConfigList([])) };
    await expect(ohttpJson(other, 'GET', '/health')).rejects.toThrow(/missing/);
    expect(sent).toBe(1);
  });

  it('a key stated to live longer than 25 hours, or without a stated lifetime, is refused before sending (review 97b)', async () => {
    const t = Date.parse('2026-12-19T00:00:00Z');
    const ring = await KeyRing.open(path.join(tmp(), 'k.json'), { now: () => t, periodMs: 7 * DAY, graceMs: DAY });
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), keyRing: ring, freeCreditsPerDay: 1, relayLimitPerMin: 100, maxBody: 100_000 } as any);
    let sent = 0;
    const f0 = inProcessFetch(app.handle, 'long-user');
    const f = (async (u: any, i?: any) => { if (String(u).endsWith('/relay')) sent++; return f0(u, i); }) as typeof fetch;
    const c = await (await f('http://x/api/config')).json() as any;
    const o = { relayUrl: 'http://x/api/relay', gatewayKeyConfig: c.gatewayKeyConfig, gatewayKeyConfigs: c.gatewayKeyConfigs, gatewayKeysExt: c.gatewayKeysExt, fetchImpl: f, now: () => t };
    await expect(ohttpJson(o, 'GET', '/health')).rejects.toThrow(/valid for 192 hours, more than r0's 25; nothing was sent/);
    await expect(ohttpJson({ ...o, gatewayKeysExt: undefined, requireLifetimes: true }, 'GET', '/health')).rejects.toThrow(/did not state how long its relay keys live/);
    expect(sent).toBe(0);
  });
});

describe('daily relay keys (item 88)', () => {
  it('defaults to 1 day + 1 hour, and a shorter period caps keys made under a longer one at restart', async () => {
    let t = Date.parse('2026-12-19T20:00:00Z');
    const file = path.join(tmp(), 'k.json');
    const weekly = await KeyRing.open(file, { now: () => t, periodMs: 7 * DAY, graceMs: DAY });
    expect(weekly.info()[0].expires).toBe('2026-12-27T20:00:00.000Z');
    t = Date.parse('2026-12-20T21:30:00Z'); // 25.5 hours later: past the new period + grace
    const made: number[] = [];
    const daily = await KeyRing.open(file, { now: () => t, onNew: (k) => made.push(k.keyId) });
    expect(made).toEqual([18, 19]); // the old pair was due under the new period, so a new pair was made at once
    expect(daily.accepted().map((k) => k.keyId).sort()).toEqual([18, 19]); // old pair past 1 day + 1 hour: gone
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).keys.map((k: any) => k.id)).toEqual([18, 19]);
    expect(daily.info()[0]).toMatchObject({ notBefore: '2026-12-20T21:30:00.000Z', currentUntil: '2026-12-21T21:30:00.000Z', expires: '2026-12-21T22:30:00.000Z' });
  });
  it('a key still inside the new grace hour stays accepted until then, never longer than before', async () => {
    let t = Date.parse('2026-12-19T20:00:00Z');
    const file = path.join(tmp(), 'k.json');
    await KeyRing.open(file, { now: () => t, periodMs: 7 * DAY, graceMs: DAY });
    t = Date.parse('2026-12-20T20:30:00Z'); // 24.5 hours later
    const daily = await KeyRing.open(file, { now: () => t });
    expect(daily.accepted().map((k) => k.keyId).sort()).toEqual([16, 17, 18, 19]);
    const old = JSON.parse(fs.readFileSync(file, 'utf8')).keys.find((k: any) => k.id === 16);
    expect(old).toMatchObject({ currentUntil: '2026-12-20T20:00:00.000Z', acceptUntil: '2026-12-20T21:00:00.000Z' });
    t = Date.parse('2026-12-20T21:00:00Z'); await daily.rotate();
    expect(daily.accepted().map((k) => k.keyId).sort()).toEqual([18, 19]);
  });
});

describe('review 85a: lifetimes and device clocks', () => {
  it('a wrong device clock costs one reload, never a blocked send', async () => {
    let t = Date.parse('2026-12-20T00:00:00Z');
    const ring = await KeyRing.open(path.join(tmp(), 'k.json'), { now: () => t });
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), keyRing: ring, freeCreditsPerDay: 1, relayLimitPerMin: 100, maxBody: 100_000 } as any);
    const f = inProcessFetch(app.handle, 'clock-user');
    const cfg = async () => (await f('http://x/api/config')).json() as Promise<any>;
    const c = await cfg();
    for (const skew of [-3 * 3600_000, 30 * 3600_000]) { // 3 hours behind (key "not valid yet"), 30 hours ahead ("expired")
      let reloads = 0;
      const o = { relayUrl: 'http://x/api/relay', gatewayKeyConfig: c.gatewayKeyConfig, gatewayKeyConfigs: c.gatewayKeyConfigs, gatewayKeysExt: c.gatewayKeysExt, fetchImpl: f, now: () => t + skew, onKeyRejected: async () => { reloads++; return cfg(); } };
      expect((await ohttpJson(o, 'GET', '/health')).status).toBe(200);
      expect(reloads).toBe(1);
    }
  });
});

describe('rotation settings from the environment (review 97g)', () => {
  it('accepts whole numbers in range and falls back to the defaults otherwise', async () => {
    const { rotationFromEnv, DEFAULT_PERIOD_MS, DEFAULT_GRACE_MS } = await import('../src/keyRing.ts');
    const warn: string[] = [];
    expect(rotationFromEnv({})).toEqual({ periodMs: DEFAULT_PERIOD_MS, graceMs: DEFAULT_GRACE_MS });
    expect(rotationFromEnv({ R0_OHTTP_ROTATE_MS: '40000', R0_OHTTP_GRACE_MS: '20000' })).toEqual({ periodMs: 40000, graceMs: 20000 });
    for (const [p, g] of [['abc', '-1'], ['0', 'NaN'], ['1e12', '7200000'], ['40000.5', '']]) {
      const r = rotationFromEnv({ R0_OHTTP_ROTATE_MS: p, R0_OHTTP_GRACE_MS: g }, (m) => warn.push(m));
      expect(r.periodMs).toBe(DEFAULT_PERIOD_MS);
      expect(r.graceMs).toBe(DEFAULT_GRACE_MS);
    }
    expect(warn.length).toBe(7);
    expect(warn[0]).toMatch(/R0_OHTTP_ROTATE_MS=abc is not a whole number from 10000 to 86400000; using 86400000/);
  });
});
