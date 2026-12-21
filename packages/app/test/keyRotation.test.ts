// Item 75: when the gateway rejects the relay key, the app reloads its configuration and retries only after the new
// key is found in r0's public key log. A gateway that moves one user onto a key of its own gets no message.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey, gatewayKeys } from '../../gateway/src/ohttpLayer.ts';
import { KeyLog } from '../../gateway/src/keyLog.ts';
import { ReceiptBook } from '../../gateway/src/receipts.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { bytesToHex, randomBytes } from '../../attest/src/bytes.ts';
import { ohttpJson } from '../../attest/src/client.ts';

const KEY_PROBLEM = () => new Response(JSON.stringify({ type: 'https://iana.org/assignments/http-problem-types#ohttp-key', title: 'unknown key' }), { status: 400, headers: { 'content-type': 'application/problem+json' } });
let logged: typeof fetch, unlogged: typeof fetch;
let target: typeof fetch;
let rejectNext = false, relayCalls = 0;
const store = new Map<string, string>();

beforeAll(async () => {
  setLogSink(() => {});
  const book = new ReceiptBook(fs.mkdtempSync(path.join(os.tmpdir(), 'r0app-book-')), ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  const up = await MockUpstream.create(0);
  const issuer = await CreditIssuer.create();
  const gk = await loadOrCreateGatewayKey();
  const gkOther = await loadOrCreateGatewayKey();
  const keylog = new KeyLog(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r0app-kl-')), 'keylog.json'), { address: book.signer, sign: (m) => book.signText(m) });
  for (const k of gatewayKeys(gk)) keylog.add('ohttp-key', bytesToHex(k.config));
  keylog.add('credit-issuer-key', issuer.publicKeyB64);
  keylog.add('receipt-signer', book.signer);
  const deps = { upstream: up, issuer, freeCreditsPerDay: 200, relayLimitPerMin: 1000, extraRoutes: { ...book.routes(), ...keylog.routes() }, publicConfig: () => ({ receiptSigner: book.signer }) };
  logged = inProcessFetch(createApp({ ...deps, gatewayKey: gk } as any).handle);
  unlogged = inProcessFetch(createApp({ ...deps, gatewayKey: gkOther } as any).handle); // same log, its key is not in it
  (globalThis as any).fetch = (async (u: any, init?: any) => {
    const url = String(u);
    if (!url.startsWith('/api/')) return new Response('not found', { status: 404 });
    if (url === '/api/relay') { relayCalls++; if (rejectNext) { rejectNext = false; return KEY_PROBLEM(); } }
    return target(u, init);
  }) as typeof fetch;
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
});
beforeEach(() => { store.clear(); rejectNext = false; relayCalls = 0; });

describe('rotated relay key (item 75)', () => {
  it('a new key that is in the public key log: checked, then the request is retried', async () => {
    target = logged;
    const { loadConfig, ohttp } = await import('../src/lib/api.ts');
    const c = await loadConfig(true);
    rejectNext = true;
    const r = await ohttpJson(ohttp(c), 'GET', '/keylog/head');
    expect(r.status).toBe(200);
    expect(relayCalls).toBeGreaterThan(2); // rejected request, the key log check, the retry
  });
  it('a gateway that rejects the key and hands out an unlogged one gets no retry', async () => {
    target = logged;
    const { loadConfig, ohttp } = await import('../src/lib/api.ts');
    const { forgetKeyLog } = await import('../src/lib/keyLog.ts');
    forgetKeyLog();
    const c = await loadConfig(true);
    rejectNext = true;
    target = unlogged; // from now on: a configuration whose key the log does not have, served by a gateway that has it
    // Before item 75 this request was retried under the unlogged key and answered.
    await expect(ohttpJson(ohttp(c), 'GET', '/keylog/head')).rejects.toThrow(/new relay key that failed the public key log check/);
  });
  it('a gateway that keeps rejecting keys cannot make the check loop', async () => {
    target = logged;
    const { loadConfig, ohttp } = await import('../src/lib/api.ts');
    const c = await loadConfig(true);
    target = (async (u: any, init?: any) => (String(u) === '/api/config' ? logged(u, init) : KEY_PROBLEM())) as typeof fetch;
    await expect(ohttpJson(ohttp(c), 'GET', '/keylog/head')).rejects.toThrow(/could not be checked against its public key log/);
    expect(relayCalls).toBeLessThan(10);
  });
});

describe('review 80a', () => {
  it('a rotation that also changes the log signer is refused, and the unchecked config is not kept', async () => {
    target = logged;
    const { loadConfig, ohttp, cachedConfig } = await import('../src/lib/api.ts');
    const c = await loadConfig(true);
    const real = logged;
    target = (async (u: any, init?: any) => {
      if (String(u) !== '/api/config') return real(u, init);
      const j = await (await real(u, init)).json();
      return new Response(JSON.stringify({ ...j, receiptSigner: '0x' + '11'.repeat(20) }), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    rejectNext = true;
    await expect(ohttpJson(ohttp(c), 'GET', '/keylog/head')).rejects.toThrow(/together with other new keys \(receiptSigner\)/);
    expect(cachedConfig()?.receiptSigner).toBe(c.receiptSigner);
    expect(JSON.parse(store.get('r0-config') ?? '{}').receiptSigner).not.toBe('0x' + '11'.repeat(20));
  });
  it('a verification whose key log could not be loaded does not send', async () => {
    const { keyLogUnchecked, KEYLOG_UNCHECKED } = await import('../src/lib/send.ts');
    expect(keyLogUnchecked({ checks: [{ id: 'keylog', status: 'warn' }] })).toBe(true);
    expect(keyLogUnchecked({ checks: [{ id: 'keylog', status: 'warn' }], keyLogHead: { size: 3, root: 'ab' } })).toBe(false);
    expect(keyLogUnchecked({ checks: [{ id: 'keylog', status: 'pass' }], keyLogHead: { size: 3, root: 'ab' } })).toBe(false);
    expect(keyLogUnchecked({ checks: [] })).toBe(false);
    const { errorDoc } = await import('../../attest/src/checkDocs.ts');
    expect(errorDoc(KEYLOG_UNCHECKED)).toMatch(/key-consistency$/);
  });
});
