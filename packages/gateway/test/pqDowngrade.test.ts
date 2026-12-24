import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KeyRing } from '../src/keyRing.ts';
import { createApp } from '../src/app.ts';
import { CreditIssuer } from '../src/credits.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { setLogSink } from '../src/log.ts';
import { ohttpJson, gatewayKeyFor, OhttpKeyRefused } from '../../attest/src/client.ts';
import { KEM_XWING, parseKeyConfigList, serializeKeyConfig, serializeKeyConfigList } from '../../attest/src/ohttp.ts';
import { bytesToHex, hexToBytes } from '../../attest/src/bytes.ts';
import { inProcessFetch } from './helpers.ts';

beforeAll(() => setLogSink(() => {}));

// SA-pqdown: the app and SDK must not quietly drop to the X25519-only relay key when the post-quantum key list is
// missing, damaged or holds only the classic key. That key is in r0's key log too, so no other check would notice.
describe('post-quantum relay key downgrade (SA-pqdown)', () => {
  it('requirePq refuses a missing, damaged or X25519-only key list before anything reaches the relay', async () => {
    const t = Date.now();
    const ring = await KeyRing.open(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0-pq-')), 'k.json'), { now: () => t });
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), keyRing: ring, freeCreditsPerDay: 1, relayLimitPerMin: 100, maxBody: 100_000 } as any);
    let sent = 0;
    const f0 = inProcessFetch(app.handle, 'pq-user');
    const f = (async (u: any, i?: any) => { if (String(u).endsWith('/relay')) sent++; return f0(u, i); }) as typeof fetch;
    const c = await (await f('http://x/api/config')).json() as any;
    const o = { relayUrl: 'http://x/api/relay', gatewayKeyConfig: c.gatewayKeyConfig, gatewayKeyConfigs: c.gatewayKeyConfigs, gatewayKeysExt: c.gatewayKeysExt, fetchImpl: f, requireLifetimes: true, requirePq: true };

    // The real configuration: X-Wing is chosen and the request goes through.
    expect(gatewayKeyFor(o).kemId).toBe(KEM_XWING);
    expect((await ohttpJson(o, 'GET', '/health')).status).toBe(200);
    expect(sent).toBe(1);

    const classicOnly = bytesToHex(serializeKeyConfigList(parseKeyConfigList(hexToBytes(c.gatewayKeyConfigs)).filter((k) => k.kemId !== KEM_XWING).map(serializeKeyConfig)));
    for (const bad of [undefined, 'zz', c.gatewayKeyConfigs.slice(0, 20), classicOnly]) {
      const d = { ...o, gatewayKeyConfigs: bad };
      // Without requirePq (older behaviour, kept for tools and demo mode) this falls back to X25519.
      expect(gatewayKeyFor({ ...d, requirePq: false }).kemId).toBe(0x20);
      const e = await ohttpJson(d, 'GET', '/health').catch((x) => x);
      expect(e).toBeInstanceOf(OhttpKeyRefused); // shown as blocked with this reason, not as "could not be reached"
      expect(e).toMatchObject({ message: /post-quantum relay key .* nothing was sent/, notSent: true });
    }
    expect(sent).toBe(1);
  });
});
