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

vi.setConfig({ testTimeout: 30_000 });
const API = 'http://gw/api';
const COMPOSE = createHash('sha256').update('sdk test compose').digest('hex');
const APP = '0x' + 'ab'.repeat(20);
let f: typeof fetch, both: typeof fetch, relayUrl = '', srv: http.Server, relay: ReturnType<typeof createRelay>, offer = true;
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
  // Base, as the app contract would answer: this code hash allowed, owned by the owner wallet
  const chainRead = async (r: any) => {
    if (r.via !== 'ohttp' || r.ip) throw new Error('chain reads only through the relay');
    const q = JSON.parse(new TextDecoder().decode(r.body));
    const results = q.calls.map((c: any) => {
      const d = c.params[0].data; reads.push(d.slice(0, 10));
      if (d === '0x' + SEL_ALLOWED + COMPOSE) return { result: '0x' + '1'.padStart(64, '0') };
      if (d === '0x' + SEL_OWNER) return { result: '0x' + OWNER_WALLET.slice(2).toLowerCase().padStart(64, '0') };
      return { result: '0x' + '0'.padStart(64, '0') };
    });
    return { status: 200, headers: { 'content-type': 'application/json' }, body: { results } };
  };
  const app = createApp({ upstream: await MockUpstream.create(0), issuer, gatewayKey: gk, freeCreditsPerDay: 50, relayLimitPerMin: 1000, maxBody: 1_500_000,
    extraRoutes: { ...book.routes(), ...keylog.routes(), 'POST /chain/read': chainRead },
    publicConfig: () => ({ receiptSigner: book.signer, receiptPqKeyId: book.pqKeyId, ...(offer ? { enclaveRelay: { origin: relayUrl, appContract: APP, chainId: 8453, owner: OWNER_WALLET } } : {}) }) } as any);
  f = inProcessFetch(app.handle, 'sdk-machine');
  relay = createRelay({ gateway: API, fetchImpl: inProcessFetch(app.handle, 'phala-gateway-ip'), noClientIp: true, corsOrigin: 'https://app.r0.computer', attestation: simulatedAttestation(COMPOSE) });
  srv = http.createServer((q, s) => { relay.handle(q, s); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  relayUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  both = (async (u: any, init?: any) => (String(u).startsWith('http://gw') ? f(u, init) : fetch(u, init))) as typeof fetch;
});
afterAll(() => { srv.close(); });

const ask = [{ role: 'user', content: 'What is a receipt?' }];

describe('SDK through the enclave relay', () => {
  it('checks the relay (key log, Base, binding) before the first request, then sends everything through it', async () => {
    const r0 = new R0({ free: true, api: API, fetchImpl: both, enclaveRelay: true, allowSimulatedRelay: true } as any);
    const res: any = await r0.chat.completions.create({ messages: ask } as any);
    expect(res.choices[0].message.content).toMatch(/demo mode/);
    expect(relay.counts.attestations).toBe(1);
    expect(relay.counts.relayed).toBeGreaterThan(1);
    expect(reads).toEqual(['0x' + SEL_ALLOWED, '0x' + SEL_OWNER]);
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

  it('says so when r0 does not offer the enclave relay', async () => {
    offer = false;
    try {
      const r0 = new R0({ free: true, api: API, fetchImpl: both, enclaveRelay: true } as any);
      await expect(r0.chat.completions.create({ messages: ask } as any)).rejects.toThrow(/r0 does not offer the enclave relay yet, so nothing was sent/);
    } finally { offer = true; }
  });

  it('the command line takes --relay enclave and refuses other words', async () => {
    const out: string[] = [];
    expect(await main(['models', '--relay', 'nearby'], (s) => out.push(s))).toBe(2);
    expect(out.join('\n')).toMatch(/"enclave" for the enclave relay at Phala Cloud/);
  });
});
