// PHALA-relay: the SDK through the enclave relay (local stand-in), checked before its first request.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { R0 } from '../src/client.ts';
import { main } from '../src/r0.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { randomBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { createRelay, simulatedAttestation } from '../../relay/src/relay.ts';
import { SEL_ALLOWED, SEL_OWNER, OWNER_WALLET } from '../../attest/src/relayEnclave.ts';
import { fakeRelayChain } from '../../attest/test/fakeRelayChain.mjs';
import { pinnedTls } from '../../attest/src/pinnedFetch.node.ts';
import { bootTls } from '../../relay/src/selfCert.ts';
import https from 'node:https';

vi.setConfig({ testTimeout: 30_000 });
const API = 'http://gw/api';
const COMPOSE = createHash('sha256').update('sdk test compose').digest('hex');
const APP = '0x' + 'ab'.repeat(20);
let f: typeof fetch, both: typeof fetch, relayUrl = '', srv: http.Server, relay: ReturnType<typeof createRelay>, offer = true;
const pubReads: string[] = []; let pubLie = false;
// PHALA-relay2: the pass-through port (TLS ends in the relay with its boot key) and an impostor with another key
let tlsUrl = '', otherTlsUrl = '', tlsSrv: https.Server, otherSrv: https.Server, tlsUse: 'good' | 'other' = 'good';
const tls = bootTls(), otherTls = bootTls();
const chain = fakeRelayChain({ app: APP, compose: COMPOSE });
const reads: string[] = [];

beforeAll(async () => {
  setLogSink(() => {});
  const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0er-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  const issuer = await CreditIssuer.create();
  const gk = await loadOrCreateGatewayKey();
  const keylog = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0er-kl-')), 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  keylog.add('receipt-signer', book.signer);
  keylog.add('receipt-pq-key', book.pqKeyId);
  keylog.add('relay-compose', COMPOSE);
  // Base, as the device reads it: the app contract allows this code hash and is owned by r0's delay contract
  const chainRead = async (r: any) => {
    if (r.via !== 'ohttp' || r.ip) throw new Error('chain reads only through the relay');
    const q = JSON.parse(new TextDecoder().decode(r.body));
    const results = q.calls.map((c: any) => {
      if (c.method === 'eth_call') reads.push(c.params[0].data.slice(0, 10)); else reads.push(c.method);
      return { result: chain.rpc(c.method, c.params) };
    });
    return { status: 200, headers: { 'content-type': 'application/json' }, body: { results } };
  };
  const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000,
    extraRoutes: { ...book.routes(), ...keylog.routes(), 'POST /chain/read': chainRead },
    publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId, ...(offer ? { enclaveRelay: { origin: relayUrl, tlsOrigin: tlsUse === 'good' ? tlsUrl : otherTlsUrl, appContract: APP, chainId: 8453, owner: OWNER_WALLET } } : {}) }) } as any);
  f = inProcessFetch(app.handle, 'sdk-machine');
  relay = createRelay({ gateway: API, fetchImpl: inProcessFetch(app.handle, 'phala-gateway-ip'), noClientIp: true, corsOrigin: 'https://app.r0.computer', attestation: simulatedAttestation(COMPOSE, tls.spkiSha256) });
  srv = http.createServer((q, s) => { relay.handle(q, s); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  relayUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  tlsSrv = https.createServer({ key: tls.key, cert: tls.cert }, (q, s) => { relay.handle(q, s); });
  otherSrv = https.createServer({ key: otherTls.key, cert: otherTls.cert }, (q, s) => { relay.handle(q, s); }); // same relay, another key: as if someone in between ended TLS
  await new Promise<void>((r) => tlsSrv.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => otherSrv.listen(0, '127.0.0.1', r));
  tlsUrl = `https://127.0.0.1:${(tlsSrv.address() as AddressInfo).port}`;
  otherTlsUrl = `https://127.0.0.1:${(otherSrv.address() as AddressInfo).port}`;
  // REVIEW-D: a public Base node, as the SDK reads it beside r0's relay (pubLie: it answers another owner)
  const publicNode = async (init: any) => {
    const q = JSON.parse(init.body);
    pubReads.push(q.method);
    let result = chain.rpc(q.method, q.params);
    if (pubLie && q.method === 'eth_call' && String(q.params[0].data).startsWith('0x8da5cb5b')) result = '0x' + '00'.repeat(12) + 'de'.repeat(20);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: q.id, result }), { headers: { 'content-type': 'application/json' } });
  };
  both = (async (u: any, init?: any) => (String(u).startsWith('http://gw') ? f(u, init) : String(u) === 'https://mainnet.base.org' ? publicNode(init) : fetch(u, init))) as typeof fetch;
});
afterAll(() => { srv.close(); tlsSrv.close(); otherSrv.close(); });

const ask = [{ role: 'user', content: 'What is a receipt?' }];

describe('SDK through the enclave relay', () => {

  it('checks the relay (key log, Base, binding) before the first request, then sends everything through it', async () => {
    const r0 = new R0({ free: true, api: API, fetchImpl: both, enclaveRelay: true, allowSimulatedRelay: true } as any);
    const res: any = await r0.chat.completions.create({ messages: ask } as any);
    expect(res.choices[0].message.content).toMatch(/demo mode/);
    expect(relay.counts.attestations).toBe(1);
    expect(relay.counts.relayed).toBeGreaterThan(1);
    expect(reads.slice(0, 3)).toEqual(['0x' + SEL_ALLOWED, '0x' + SEL_OWNER, 'eth_getCode']); // allowed, owned by the delay contract (its code compared)
    const before = relay.counts.relayed;
    await r0.chat.completions.create({ messages: ask } as any);
    expect(relay.counts.attestations).toBe(1); // the check is kept for 10 minutes
    expect(relay.counts.relayed).toBeGreaterThan(before);
  });

  it('a relay that is only simulated is refused in normal use: nothing is sent through it', async () => {
    const before = relay.counts.relayed;
    const r0 = new R0({ free: true, api: API, fetchImpl: both, enclaveRelay: true } as any);
    await expect(r0.chat.completions.create({ messages: ask } as any)).rejects.toThrow(/The enclave relay is not answering \(SIMULATED ENCLAVE RELAY: no hardware, for local tests only: no\)\. Nothing was sent\. Run without --relay enclave/);
    expect(relay.counts.relayed).toBe(before);
  });

  it('PHALA-relay2: in Node the SDK uses the pass-through port and checks the TLS key of its own connection', async () => {
    const t = pinnedTls();
    const r0 = new R0({ free: true, api: API, fetchImpl: both, enclaveRelay: true, allowSimulatedRelay: true, enclaveTls: t } as any);
    const before = relay.counts.relayed;
    const res: any = await r0.chat.completions.create({ messages: ask } as any);
    expect(res.choices[0].message.content).toMatch(/demo mode/);
    expect(t.seen()).toBe(tls.spkiSha256);
    expect(t.sent).toBeGreaterThan(1); // the check and the messages went over the pinned connection
    expect(relay.counts.relayed).toBeGreaterThan(before);
  });

  it('PHALA-relay2: another TLS key than the quote names (someone in between): refused, nothing sent', async () => {
    tlsUse = 'other';
    try {
      const t = pinnedTls();
      const before = relay.counts.relayed;
      const r0 = new R0({ free: true, api: API, fetchImpl: both, enclaveRelay: true, allowSimulatedRelay: true, enclaveTls: t } as any);
      await expect(r0.chat.completions.create({ messages: ask } as any)).rejects.toThrow(/This connection's TLS key is the enclave's key named in the quote: no.*Nothing was sent/);
      expect(t.sent).toBe(1); // only the attestation request, which carries just a nonce
      expect(relay.counts.relayed).toBe(before);
    } finally { tlsUse = 'good'; }
  });

  it('PHALA-relay2: a relay address that is not Phala\'s is refused before anything is sent', async () => {
    const { enclaveInfo } = await import('../src/sdk.ts');
    const okInfo = { origin: 'https://0123-8080.dstack-base-prod7.phala.network', tlsOrigin: 'https://0123-8443s.dstack-base-prod7.phala.network', appContract: APP, chainId: 8453, owner: OWNER_WALLET };
    expect(enclaveInfo({ enclaveRelay: okInfo }).origin).toBe(okInfo.origin);
    for (const bad of [{ origin: 'https://relay.r0.computer' }, { tlsOrigin: 'https://relay.r0.computer' }, { tlsOrigin: 'https://phala.network.example.com' }, { origin: 'http://0123-8080.dstack-base-prod7.phala.network' }])
      expect(() => enclaveInfo({ enclaveRelay: { ...okInfo, ...bad } })).toThrow(/not Phala's/);
  });

  it('PHALA-relay2: r0 relay-check and r0.relay.check() print the delay contract lines', async () => {
    const r0 = new R0({ free: true, api: API, fetchImpl: both, allowSimulatedRelay: true, enclaveTls: pinnedTls() } as any);
    const r = await r0.relay.check();
    expect(r.ok).toBe(true);
    expect(r.lines).toEqual(['Relay code last changed 3 January 2027.']);
    expect(r.check!.checks.map((c) => c.id)).toContain('relay-tls');
    const { relayCodeLines } = await import('../src/sdk.ts');
    expect(relayCodeLines({ ...r.check!, delay: { contract: '0x', lastChanged: 1_798_934_400, waiting: [{ hash: 'aa', readyAt: 1_799_157_600, tx: '0x' + 'cd'.repeat(32), source: 'https://github.com/r0computer/r0/compare/a...b' }], changes: [] } })).toEqual([
      'Relay code last changed 3 January 2027.',
      `New relay code is waiting. It can start on 5 January, 14:00 UTC. Transaction: https://basescan.org/tx/0x${'cd'.repeat(32)} Compose diff: https://github.com/r0computer/r0/compare/a...b`,
    ]);
  });

  it('PHALA-relay2: r0 relay-check prints the checks and the code line; a simulated relay is a failure (exit 1)', async () => {
    const out: string[] = [];
    expect(await main(['relay-check', '--api', API], (s) => out.push(s), both)).toBe(1);
    const t = out.join('\n');
    expect(t).toMatch(/SIMULATED ENCLAVE RELAY/);
    expect(t).toMatch(/New relay code can start only 48 hours after it is announced in public/);
    expect(t).toContain('Relay code last changed 3 January 2027.');
  });

  it('says so when r0 does not offer the enclave relay', async () => {
    offer = false;
    try {
      const r0 = new R0({ free: true, api: API, fetchImpl: both, enclaveRelay: true } as any);
      await expect(r0.chat.completions.create({ messages: ask } as any)).rejects.toThrow(/r0 does not offer the enclave relay yet, so nothing was sent/);
      // NIGHT-42d: relay-check and relay.check() say there is nothing to check, without naming --relay enclave
      const r = await new R0({ free: true, api: API, fetchImpl: both } as any).relay.check();
      expect(r).toMatchObject({ ok: false, lines: [], error: "r0 does not offer the enclave relay yet, so there is nothing to check. Requests use r0's own relay until it starts." });
      const out: string[] = [];
      expect(await main(['relay-check', '--api', API], (s) => out.push(s), both)).toBe(1);
      expect(out.join('\n')).toBe("r0 does not offer the enclave relay yet, so there is nothing to check. Requests use r0's own relay until it starts.");
    } finally { offer = true; }
  });

  it('the command line takes --relay enclave and refuses other words', async () => {
    const out: string[] = [];
    expect(await main(['models', '--relay', 'nearby'], (s) => out.push(s))).toBe(2);
    expect(out.join('\n')).toMatch(/"enclave" for the enclave relay at Phala Cloud/);
  });
  it('REVIEW-D: what the verdict rests on is read from a public Base node too; a different answer fails the check', async () => {
    pubLie = true;
    const later = Date.now() + 11 * 60_000; // past the 10 minutes a passed check is kept
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => later);
    try {
      const bad = await new R0({ free: true, api: API, fetchImpl: both, enclaveRelay: true, allowSimulatedRelay: true } as any).relay.check();
      expect(bad.ok).toBe(false);
      expect(JSON.stringify(bad)).toMatch(/r0's answer from Base and a public Base node's answer differ/);
    } finally { pubLie = false; clock.mockRestore(); }
    pubReads.length = 0;
    const ok = await new R0({ free: true, api: API, fetchImpl: both, enclaveRelay: true, allowSimulatedRelay: true } as any).relay.check();
    expect(ok.ok).toBe(true);
    expect(pubReads).toContain('eth_call'); expect(pubReads).toContain('eth_getCode'); expect(pubReads).not.toContain('eth_getLogs');
  });
});
