// PHALA-relay part 1: the enclave relay on the local dstack stand-in (no Phala, no account, no money).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { createRelay, dstackAttestation, simulatedAttestation, relayReportDataNode, relayCli, RELAY_TOKEN_HEADER, ENCLAVE_BUSY } from '../src/relay.ts';
import { startDstackSim } from '../src/dstackSim.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey } from '../../gateway/src/ohttpLayer.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { enclaveRelayFromEnv, isEnclaveRelay } from '../../gateway/src/enclaveRelay.ts';
import { ohttpJson, privateChat } from '../../attest/src/client.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { verifyMockReport } from '../../attest/src/mock.ts';
import { newNonce } from '../../attest/src/near.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';
import { verifyRelayEnclave, checkRelayEnclave, relayReportData, relayFailWords, SEL_ALLOWED, SEL_OWNER, OWNER_WALLET, type EnclaveRelayInfo } from '../../attest/src/relayEnclave.ts';
import { composeYaml, appCompose, composeHash } from '../../../scripts/phala-relay.mjs';
import { fakeRelayChain } from '../../attest/test/fakeRelayChain.mjs';
import { pinnedTls, OTHER_KEY } from '../../attest/src/pinnedFetch.node.ts';

const SECRET = 'meet me at the north gate at nine';
const TOKEN = 'enclave-only-token-' + 'x'.repeat(24);
const COMPOSE = createHash('sha256').update('test compose').digest('hex');
const APP = '0x' + 'ab'.repeat(20);
const ORIGIN = 'http://127.0.0.1:1';
const info: EnclaveRelayInfo = { origin: ORIGIN, appContract: APP, chainId: 8453, owner: OWNER_WALLET };
const passDcap = async () => ({ ok: true, status: 'UpToDate', advisories: [] });
const TLSKEY = createHash('sha256').update('test tls key').digest('hex');
/** Base as the device reads it: the app contract, owned by r0's delay contract (real runtime code). */
const fake = (o: Partial<Parameters<typeof fakeRelayChain>[0]> = {}) => fakeRelayChain({ app: APP, compose: COMPOSE, ...o });
const chain = (o: Partial<Parameters<typeof fakeRelayChain>[0]> = {}) => { const f = fake(o); return { call: async (t: string, d: string) => f.call(t, d), read: async (m: string, p: unknown[]) => f.read(m, p) }; };
const base = { info, logged: [COMPOSE], fetchCollateral: async () => ({}), ...chain(), dcap: passDcap };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-dstack-'));
const sock = (n: string) => path.join(tmp, n + '.sock');
const stops: (() => Promise<void>)[] = [];
afterAll(async () => { for (const s of stops) await s(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('enclave relay attestation on the dstack stand-in', () => {
  let attest: (n: string) => Promise<any>;
  beforeAll(async () => { stops.push(await startDstackSim(sock('ok'), { compose: COMPOSE, appId: APP })); attest = dstackAttestation(sock('ok'), TLSKEY); });

  it('the relay takes the compose hash from the boot log and binds the nonce: every check passes', async () => {
    const nonce = newNonce();
    const doc = await attest(nonce);
    expect(doc).toMatchObject({ v: 2, kind: 'r0-relay-enclave', tee: 'tdx', compose: COMPOSE, tlsKey: TLSKEY });
    expect(relayReportDataNode(nonce, COMPOSE, TLSKEY)).toBe(relayReportData(nonce, COMPOSE, TLSKEY)); // relay and device agree
    const r = await verifyRelayEnclave(doc, nonce, base);
    expect(r.checks.map((c) => `${c.id}:${c.status}`)).toEqual(['keylog:pass', 'intel:pass', 'debug:pass', 'binding:pass', 'eventlog:pass', 'compose:pass', 'app:pass', 'contract:pass', 'owner:pass', 'announced:pass']);
    expect(r).toMatchObject({ ok: true, simulated: false, summary: 'Enclave relay checked', tlsKey: TLSKEY });
    expect(r.delay).toMatchObject({ lastChanged: 1_798_934_400, waiting: [], changes: [] });
  });

  it('a document for another nonce (a replay) fails the binding', async () => {
    const doc = await attest(newNonce());
    const r = await verifyRelayEnclave(doc, newNonce(), base);
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.id === 'binding')!.status).toBe('fail');
  });

  it('fails without a real Intel signature (the stand-in has none) when the DCAP step is not replaced', async () => {
    const nonce = newNonce();
    const r = await verifyRelayEnclave(await attest(nonce), nonce, { ...base, dcap: undefined });
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.id === 'intel')!.status).toBe('fail');
  });

  it('a code hash missing from the key log, unknown to the contract, or a log that could not be read: fail', async () => {
    const nonce = newNonce(), doc = await attest(nonce);
    for (const o of [{ logged: ['00'.repeat(32)] }, { logged: undefined }, chain({ allowed: false })]) {
      const r = await verifyRelayEnclave(doc, nonce, { ...base, ...o });
      expect(r.ok).toBe(false);
      expect(relayFailWords(r)).toMatch(/key log|contract/);
    }
  });

  it('a delay contract not owned by the owner wallet fails, also when /config names that other owner', async () => {
    const nonce = newNonce(), doc = await attest(nonce);
    const other = '0x' + '12'.repeat(20);
    for (const o of [chain({ owner: other }), { ...chain({ owner: other }), info: { ...info, owner: other } }]) {
      const r = await verifyRelayEnclave(doc, nonce, { ...base, ...o });
      expect(r.checks.find((c) => c.id === 'owner')!.status).toBe('fail');
    }
  });

  it('PHALA-relay2: the app contract must be owned by the published delay contract (48 hours, this app, this code)', async () => {
    const nonce = newNonce(), doc = await attest(nonce);
    const cases: [Partial<Parameters<typeof fakeRelayChain>[0]>, RegExp][] = [
      [{ appOwner: OWNER_WALLET }, /not r0's published delay contract/], // owned by the wallet directly: one quiet transaction could change the code
      [{ code: 'ff'.repeat(100) }, /not r0's published delay contract/], // some other contract
      [{ delaySeconds: 3600 }, /shorter than 48 hours/],
    ];
    for (const [o, why] of cases) {
      const r = await verifyRelayEnclave(doc, nonce, { ...base, ...chain(o) });
      const c = r.checks.find((x) => x.id === 'owner')!;
      expect(c.status).toBe('fail');
      expect(c.detail).toMatch(why);
      expect(r.ok).toBe(false);
    }
    // no way to read the code: fail, not pass
    const r = await verifyRelayEnclave(doc, nonce, { ...base, read: undefined });
    expect(r.checks.find((x) => x.id === 'owner')!.status).toBe('fail');
  });

  it('PHALA-relay2: code allowed without its 48 hours in the delay contract fails', async () => {
    const nonce = newNonce(), doc = await attest(nonce);
    for (const o of [{ announcedAt: 1_798_934_400 - 3600 }, { allowedAt: 0 }]) {
      const r = await verifyRelayEnclave(doc, nonce, { ...base, ...chain(o) });
      expect(r.checks.find((x) => x.id === 'announced')!.status).toBe('fail');
      expect(r.ok).toBe(false);
    }
  });

  it('PHALA-relay2: waiting code and changes are read, with the transaction and the compose diff', async () => {
    const nonce = newNonce(), doc = await attest(nonce);
    const next = createHash('sha256').update('next compose').digest('hex');
    const src = 'https://github.com/r0computer/r0/compare/abc...def#diff-app-compose';
    const owner = '0xf2fde38b' + '00'.repeat(12) + '12'.repeat(20);
    const r = await verifyRelayEnclave(doc, nonce, { ...base, ...chain({ waiting: [{ hash: next, readyAt: 1_799_157_600, block: 777, tx: '0x' + 'cd'.repeat(32), source: src }], changes: [{ data: owner, readyAt: 1_799_200_000 }] }) });
    expect(r.ok).toBe(true); // waiting code is shown, not a failure
    expect(r.delay!.waiting).toEqual([{ hash: next, readyAt: 1_799_157_600, tx: '0x' + 'cd'.repeat(32), source: src }]);
    expect(r.delay!.changes).toEqual([{ what: "A move of r0's app contract to a new owner", readyAt: 1_799_200_000 }]);
    // a source outside r0's GitHub is not linked
    const r2 = await verifyRelayEnclave(doc, nonce, { ...base, ...chain({ waiting: [{ hash: next, readyAt: 1_799_157_600, block: 777, source: 'https://evil.example/diff' }] }) });
    expect(r2.delay!.waiting[0].source).toBeUndefined();
  });

  it('PHALA-relay2: the TLS key of the connection must be the key in the quote (SDK and command line)', async () => {
    const nonce = newNonce(), doc = await attest(nonce);
    const good = await verifyRelayEnclave(doc, nonce, { ...base, connKey: () => TLSKEY });
    expect(good.checks.find((c) => c.id === 'relay-tls')!.status).toBe('pass');
    for (const k of ['00'.repeat(32), undefined]) {
      const r = await verifyRelayEnclave(doc, nonce, { ...base, connKey: () => k });
      expect(r.checks.find((c) => c.id === 'relay-tls')!.status).toBe('fail');
      expect(r.ok).toBe(false);
    }
    // a web page cannot see the certificate: no tls line at all (the app says so in words)
    expect((await verifyRelayEnclave(doc, nonce, base)).checks.some((c) => c.id === 'relay-tls')).toBe(false);
    // the key is bound in the quote: a document naming another key fails the binding
    const r = await verifyRelayEnclave({ ...doc, tlsKey: '11'.repeat(32) }, nonce, { ...base, connKey: () => '11'.repeat(32) });
    expect(r.checks.find((c) => c.id === 'binding')!.status).toBe('fail');
  });

  it('an old v1 relay (no TLS key) is refused', async () => {
    const nonce = newNonce(), doc = await attest(nonce);
    const r = await verifyRelayEnclave({ ...doc, v: 1, tlsKey: undefined } as any, nonce, base);
    expect(r.ok).toBe(false);
    expect(r.checks[0].detail).toMatch(/old relay/);
  });

  it('another app id at boot (someone else\'s deployment of the same code) fails', async () => {
    const nonce = newNonce(), doc = await attest(nonce);
    const f = fake();
    const r = await verifyRelayEnclave(doc, nonce, { ...base, info: { ...info, appContract: '0x' + 'cd'.repeat(20) }, call: async (t, d) => f.call(t === '0x' + 'cd'.repeat(20) ? APP : t, d) });
    expect(r.checks.find((c) => c.id === 'app')!.status).toBe('fail');
  });

  it('debug mode and a changed event log fail', async () => {
    stops.push(await startDstackSim(sock('debug'), { compose: COMPOSE, appId: APP, debug: true }));
    stops.push(await startDstackSim(sock('badlog'), { compose: COMPOSE, appId: APP, badLog: true }));
    let nonce = newNonce();
    let r = await verifyRelayEnclave(await dstackAttestation(sock('debug'), TLSKEY)(nonce), nonce, base);
    expect(r.checks.find((c) => c.id === 'debug')!.status).toBe('fail');
    nonce = newNonce();
    // the changed log names another compose hash first, so the relay itself refuses to bind to it
    const a = dstackAttestation(sock('badlog'), TLSKEY);
    const doc = await a(nonce);
    r = await verifyRelayEnclave(doc, nonce, base);
    expect(r.ok).toBe(false);
  });

  it('a simulated relay is never a pass in a release, and is labelled when allowed locally', async () => {
    const nonce = newNonce();
    const doc = await simulatedAttestation(COMPOSE, TLSKEY)(nonce);
    const r = await verifyRelayEnclave(doc as any, nonce, base);
    expect(r).toMatchObject({ ok: false, simulated: true });
    const l = await verifyRelayEnclave(doc as any, nonce, { ...base, allowSimulated: true });
    expect(l).toMatchObject({ ok: true, simulated: true, summary: 'Simulated enclave relay: no hardware, for local tests only' });
  });

  it('a relay that does not answer gives "The enclave relay is not answering"', async () => {
    const r = await checkRelayEnclave({ ...base, fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as any });
    expect(r).toMatchObject({ ok: false, summary: 'The enclave relay is not answering' });
  });
});

describe('enclave relay in front of the gateway', () => {
  let srv: http.Server, url = '', gwFetch: typeof fetch, cfg: any, relay: ReturnType<typeof createRelay>;
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const logs: string[] = [], relayLogs: unknown[] = [];
  beforeAll(async () => {
    setLogSink((l) => logs.push(l));
    stops.push(await startDstackSim(sock('gw'), { compose: COMPOSE, appId: APP }));
    // the gateway's limit per address is 2 a minute here: the enclave relay is one address for everyone
    const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, gatewayLimitPerMin: 2, maxBody: 2_000_000,
      enclaveRelay: { tokenSha256: createHash('sha256').update(TOKEN).digest('hex'), limitPerMin: 1000 } } as any);
    gwFetch = inProcessFetch(app.handle, 'phala-gateway-ip');
    const spy = (async (u: any, init: any = {}) => { seen.push({ url: String(u), headers: { ...(init.headers ?? {}) } }); return gwFetch(u, init); }) as typeof fetch;
    relay = createRelay({ gateway: 'http://gw/api', fetchImpl: spy, noClientIp: true, globalPerMin: 40, maxStreams: 3, corsOrigin: 'https://app.r0.computer', upstreamToken: TOKEN, attestation: dstackAttestation(sock('gw'), TLSKEY), log: (x) => relayLogs.push(x) });
    srv = http.createServer((q, s) => { relay.handle(q, s); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    cfg = await (await fetch(url + '/api/config', { headers: { origin: 'https://app.r0.computer', 'x-forwarded-for': '198.51.100.9', cookie: 'a=b' } })).json();
  });
  afterAll(() => { srv.close(); });

  it('CORS: only the app origin, a long preflight cache, the needed headers', async () => {
    const p = await fetch(url + '/api/relay', { method: 'OPTIONS', headers: { origin: 'https://app.r0.computer', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
    expect(p.status).toBe(204);
    expect(p.headers.get('access-control-allow-origin')).toBe('https://app.r0.computer');
    expect(p.headers.get('access-control-max-age')).toBe('86400');
    expect(p.headers.get('access-control-allow-methods')).toBe('GET, POST');
    expect(p.headers.get('access-control-allow-credentials')).toBeNull();
    const g = await fetch(url + '/api/config', { headers: { origin: 'https://evil.example' } });
    expect(g.headers.get('access-control-allow-origin')).toBe('https://app.r0.computer'); // a browser on another site cannot read it
  });

  it('a full encrypted chat through the enclave relay: the gateway sees the token, never the client\'s address or headers, and does not limit it per address', async () => {
    const o = { relayUrl: url + '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs };
    const model = cfg.models[0].id;
    for (let i = 0; i < 3; i++) { // more than the per-address limit of 2
      const nonce = newNonce();
      const v = verifyMockReport((await ohttpJson(o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
      const pend = [await prepareToken(b64urlDecode(cfg.issuerKey))];
      const j = await (await gwFetch('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) })).json();
      const credits = [await pend[0].finalize(b64urlDecode(j.responses[0]))];
      let text = '';
      for await (const ev of privateChat(o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: SECRET }], credits })) if (ev.delta) text += ev.delta;
      expect(text).toMatch(/demo mode/);
    }
    const relayed = seen.filter((s) => s.url.endsWith('/gateway'));
    expect(relayed.length).toBe(6);
    for (const r of relayed) expect(r.headers).toEqual({ 'content-type': 'message/ohttp-chunked-req', [RELAY_TOKEN_HEADER]: TOKEN });
    expect(Object.keys(seen.find((s) => s.url.endsWith('/config'))!.headers)).toEqual([RELAY_TOKEN_HEADER]);
    expect(logs.join('\n')).not.toMatch(/north gate|198\.51\.100\.9|enclave-only-token/);
  });

  it('without the token the same relay would be limited per address (the gateway\'s own limit)', async () => {
    const plain = createRelay({ gateway: 'http://gw/api', fetchImpl: gwFetch, noClientIp: true });
    const s2 = http.createServer((q, s) => { plain.handle(q, s); });
    await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r));
    const u2 = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
    const st: number[] = [];
    for (let i = 0; i < 4; i++) st.push((await fetch(u2 + '/api/relay', { method: 'POST', body: 'x' })).status);
    s2.close();
    expect(st).toContain(429);
  });

  it('/attestation answers a fresh nonce with a quote and log; a bad nonce is refused', async () => {
    const nonce = newNonce();
    const d = await (await fetch(`${url}/attestation?nonce=${nonce}`)).json();
    const r = await verifyRelayEnclave(d as any, nonce, base);
    expect(r.ok).toBe(true);
    expect((await fetch(`${url}/attestation?nonce=12`)).status).toBe(400);
    expect((await fetch(`${url}/attestation?nonce=${nonce}`, { method: 'POST' })).status).toBe(405);
  });

  it('the global limit counts everyone together, whatever address they claim', async () => {
    const r2 = createRelay({ gateway: 'http://gw/api', fetchImpl: gwFetch, noClientIp: true, globalPerMin: 3, trustProxy: true });
    const s2 = http.createServer((q, s) => { r2.handle(q, s); });
    await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r));
    const u2 = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
    const st: number[] = [];
    for (let i = 0; i < 5; i++) st.push((await fetch(u2 + '/api/health', { headers: { 'x-forwarded-for': `203.0.113.${i}` } })).status);
    s2.close();
    expect(st.filter((x) => x === 429).length).toBe(2);
  });

  it('a cap on open streams: past it, a plain "busy" with a retry hint', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const slow = (async () => { await hold; return new Response('{}', { headers: { 'content-type': 'application/json' } }); }) as any;
    const r2 = createRelay({ gateway: 'http://gw/api', fetchImpl: slow, noClientIp: true, maxStreams: 2 });
    const s2 = http.createServer((q, s) => { r2.handle(q, s); });
    await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r));
    const u2 = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
    const a = fetch(u2 + '/api/health'), b = fetch(u2 + '/api/health');
    await new Promise((r) => setTimeout(r, 100));
    const c = await fetch(u2 + '/api/health');
    expect(c.status).toBe(503);
    expect(c.headers.get('retry-after')).toBe('2');
    expect((await c.json()).error).toBe(ENCLAVE_BUSY);
    release();
    expect((await a).status).toBe(200); expect((await b).status).toBe(200);
    expect((await fetch(u2 + '/api/health')).status).toBe(200); // room again
    s2.close();
  });

  it('logs nothing but the hourly counts (an upstream error is counted, not logged)', async () => {
    const r2 = createRelay({ gateway: 'http://gw/api', fetchImpl: (async () => { throw new Error('down'); }) as any, noClientIp: true, log: (x) => relayLogs.push(x) });
    const s2 = http.createServer((q, s) => { r2.handle(q, s); });
    await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r));
    const res = await fetch(`http://127.0.0.1:${(s2.address() as AddressInfo).port}/api/health`);
    s2.close();
    expect(res.status).toBe(502);
    expect(r2.counts.errors).toBe(1);
    expect(relayLogs).toEqual([]);
  });

  it('free credits and the free trial are refused there too (r0 gives them out per address)', async () => {
    expect((await fetch(url + '/api/credits/free', { method: 'POST' })).status).toBe(403);
    expect((await fetch(url + '/api/credits/shielded-trial', { method: 'POST' })).status).toBe(403);
  });
});

describe('enclave relay settings', () => {
  it('the command line refuses address settings in enclave mode and a simulated hash that is not one', async () => {
    const err: string[] = [];
    expect(await relayCli([], { R0_RELAY_ENCLAVE: '1', R0_TRUST_PROXY: '1' }, () => {}, (s) => err.push(s))).toBe(2);
    expect(await relayCli([], { R0_RELAY_ENCLAVE: '1', R0_RELAY_SIMULATED: 'abc' }, () => {}, (s) => err.push(s))).toBe(2);
    expect(await relayCli([], { R0_RELAY_ENCLAVE: '1', R0_RELAY_SIMULATED: COMPOSE, R0_RELAY_GLOBAL: '0' }, () => {}, (s) => err.push(s))).toBe(2);
    expect(err.join('\n')).toMatch(/never reads client addresses[\s\S]*compose hash[\s\S]*whole numbers/);
  });

  it('starts in simulated mode and says so; TLS ends in the relay with a key made at boot, named in every quote', async () => {
    const out: string[] = [];
    const srv = await relayCli([], { R0_RELAY_ENCLAVE: '1', R0_RELAY_SIMULATED: COMPOSE, PORT: '0', R0_RELAY_TLS_PORT: '0', R0_RELAY_TOKEN: TOKEN }, (s) => out.push(s), () => {}) as http.Server;
    const port = (srv.address() as AddressInfo).port;
    const tlsSrv = (srv as any).tlsServer as https.Server;
    if (!tlsSrv.listening) await new Promise((r) => tlsSrv.once('listening', r));
    const tlsPort = (tlsSrv.address() as AddressInfo).port;
    const nonce = newNonce();
    const d = await (await fetch(`http://127.0.0.1:${port}/attestation?nonce=${nonce}`)).json();
    const start = JSON.parse(out[0]);
    expect(start).toMatchObject({ event: 'relay_start', enclave: 'simulated', token: true, tlsKey: d.tlsKey });
    expect(out.join('\n')).not.toContain(TOKEN);
    expect(d).toMatchObject({ v: 2, tee: 'simulated', compose: COMPOSE, reportData: relayReportData(nonce, COMPOSE, d.tlsKey) });
    // the pass-through port: the key of this very connection is the one in the quote
    const t = pinnedTls();
    const n2 = newNonce();
    const d2 = await (await t.fetch(`https://127.0.0.1:${tlsPort}/attestation?nonce=${n2}`)).json();
    expect(t.seen()).toBe(d2.tlsKey);
    expect(d2.tlsKey).toBe(d.tlsKey);
    // before the check only the attestation may go out; with a pin, the same key passes and another key sends nothing
    await expect(t.fetch(`https://127.0.0.1:${tlsPort}/api/config`)).rejects.toThrow(/not checked yet/);
    t.pin(d2.tlsKey);
    expect((await t.fetch(`https://127.0.0.1:${tlsPort}/api/health`)).status).toBeGreaterThan(0);
    const sentBefore = t.sent;
    t.pin('00'.repeat(32));
    await expect(t.fetch(`https://127.0.0.1:${tlsPort}/api/relay`, { method: 'POST', body: new Uint8Array([1, 2, 3]) })).rejects.toThrow(OTHER_KEY);
    expect(t.sent).toBe(sentBefore);
    srv.close();
  });

  it('gateway: the relay is described by env, its token kept only as a hash and compared in constant time', () => {
    const h = createHash('sha256').update(TOKEN).digest('hex');
    const PH = 'https://0123abcd-8080.dstack-base-prod7.phala.network', PHS = 'https://0123abcd-8443s.dstack-base-prod7.phala.network';
    const s = enclaveRelayFromEnv({ R0_ENCLAVE_RELAY: JSON.stringify({ origin: PH + '/', tlsOrigin: PHS, appContract: APP, chainId: 8453, owner: OWNER_WALLET }), R0_ENCLAVE_RELAY_COMPOSE: COMPOSE.toUpperCase(), R0_ENCLAVE_RELAY_TOKEN_SHA256: h })!;
    expect(s).toEqual({ info: { origin: PH, tlsOrigin: PHS, appContract: APP, chainId: 8453, owner: OWNER_WALLET }, composes: [COMPOSE], tokenSha256: h, limitPerMin: 6000 });
    // PHALA-relay2: a relay address not under phala.network (a server that could see addresses) is refused
    for (const bad of ['https://relay.example', 'https://relay.r0.computer', 'https://phala.network.evil.example', 'https://evilphala.network', 'https://phala.network']) {
      expect(() => enclaveRelayFromEnv({ R0_ENCLAVE_RELAY: JSON.stringify({ ...s.info, origin: bad }), R0_ENCLAVE_RELAY_COMPOSE: COMPOSE })).toThrow(/phala\.network/);
      expect(() => enclaveRelayFromEnv({ R0_ENCLAVE_RELAY: JSON.stringify({ ...s.info, tlsOrigin: bad }), R0_ENCLAVE_RELAY_COMPOSE: COMPOSE })).toThrow(/phala\.network/);
    }
    expect(enclaveRelayFromEnv({})).toBeUndefined();
    expect(enclaveRelayFromEnv({ R0_ENCLAVE_RELAY: JSON.stringify({ ...s.info }), R0_ENCLAVE_RELAY_COMPOSE: COMPOSE, R0_RELAY_ON: '1' })!.info.default).toBe(true);
    expect(() => enclaveRelayFromEnv({ R0_ENCLAVE_RELAY: JSON.stringify({ ...s.info, origin: 'http://0123abcd-8080.dstack-base-prod7.phala.network' }), R0_ENCLAVE_RELAY_COMPOSE: COMPOSE })).toThrow(/https/);
    expect(() => enclaveRelayFromEnv({ R0_ENCLAVE_RELAY: JSON.stringify(s.info), R0_ENCLAVE_RELAY_COMPOSE: 'nope' })).toThrow(/compose/);
    expect(isEnclaveRelay(h, TOKEN)).toBe(true);
    expect(isEnclaveRelay(h, TOKEN + 'x')).toBe(false);
    expect(isEnclaveRelay(undefined, TOKEN)).toBe(false);
    expect(isEnclaveRelay(h, undefined)).toBe(false);
  });
});

describe('the compose file (infra/phala-relay)', () => {
  const dir = path.resolve(__dirname, '../../../infra/phala-relay');
  const yaml = fs.readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8');
  const json = fs.readFileSync(path.join(dir, 'app-compose.json'), 'utf8');

  it('is what scripts/phala-relay.mjs writes from the relay bundle in this commit', () => {
    const bundle = path.join(os.tmpdir(), `r0-relay-${process.pid}.mjs`);
    execFileSync('node', ['scripts/bundle-node.mjs', 'packages/relay/src/relay.ts', bundle], { cwd: path.resolve(__dirname, '../../..') });
    const y = composeYaml(fs.readFileSync(bundle, 'utf8'));
    fs.rmSync(bundle);
    expect(yaml).toBe(y);
    expect(json).toBe(appCompose(y));
    expect(fs.readFileSync(path.join(dir, 'compose-hash.txt'), 'utf8').trim()).toBe(composeHash(json));
  }, 60_000);

  it('holds the whole relay code, readable, and pins the only image by digest', () => {
    expect(yaml).toMatch(/image: node:[\w.-]+@sha256:[0-9a-f]{64}\n/);
    expect(yaml.match(/image:/g)!.length).toBe(1);
    const code = yaml.split('content: |\n')[1].split('\n').map((l) => l.slice(6)).join('\n').replace(/\$\$/g, '$');
    expect(code).toContain('function createRelay(');
    expect(code).toContain('x-r0-relay-token');
    expect(yaml).toContain('R0_RELAY_ENCLAVE: "1"');
  });

  it('no SSH, no PROXY protocol, public logs on, no local key provider, only the token as a secret', () => {
    const a = JSON.parse(json);
    expect(JSON.stringify(a)).not.toMatch(/ssh|proxy_protocol|authorized_keys/i);
    expect(a).toMatchObject({ public_logs: true, kms_enabled: true, local_key_provider_enabled: false, allowed_envs: ['R0_RELAY_TOKEN'], runner: 'docker-compose' });
    expect(yaml.split('\nconfigs:\n')[0]).not.toMatch(/R0_TRUST_PROXY|R0_APP_DIR|privileged|network_mode|cap_add|ssh/i); // the service settings (the code below names them in its help text)
  });
});
