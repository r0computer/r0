// Fuzzing the gateway's request handling: direct requests and requests inside OHTTP, on every route.
// Invariant: every request gets a response quickly, and never a 500 (an unhandled error) for bad input.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { ReceiptBook } from '../src/receipts.ts';
import { StatusWatch } from '../src/statusWatch.ts';
import { createPayments } from '../src/x402.ts';
import { setLogSink } from '../src/log.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpFetch, collect } from '../../attest/src/client.ts';
import { bytesToHex, randomBytes } from '../../attest/src/bytes.ts';
import type { Req, Res } from '../src/types.ts';

const ITERS = Number(process.env.FUZZ_ITERS ?? 300);
const SEED = Number(process.env.FUZZ_SEED ?? 20261219);
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T,>(a: T[]) => a[int(a.length)];
  return { next, int, pick };
}
const PATHS = ['/health', '/config', '/ohttp-keys', '/credits/free', '/credits/buy', '/credits/packs', '/attest/report', '/attest/provider', '/attest/nras', '/attest/nras-jwks',
  '/v1/chat', '/v1/signature', '/receipts', '/receipts/proof', '/status', '/relay', '/gateway', '/', '//x', '/../etc/passwd', '/v1/chat/', '/%00', '/receipts?x=1'];
const QUERIES = ['', 'model=demo/llama-sim', 'model=demo/llama-sim&nonce=' + 'ab'.repeat(32), 'nonce=zz', 'pack=p100', 'pack=../../', 'leaf=0x' + '00'.repeat(32), 'leaf=%ff', 'provider=tinfoil&nonce=' + '00'.repeat(32), 'chat_id=' + 'a'.repeat(5000), 'model=' + '%'.repeat(10)];
const HEADERS: [string, string[]][] = [
  ['content-type', ['application/json', 'text/plain', '', 'application/json; charset=utf-8']],
  ['x-r0-model', ['demo/llama-sim', 'nope', '', 'demo-b/llama-sim']],
  ['x-r0-credits', ['', 'a,b,c', 'x'.repeat(10000), '[]', '!!!!']],
  ['ehbp-encapsulated-key', ['', '00', 'ab'.repeat(32), 'zz'.repeat(32), 'ab'.repeat(1120)]],
  ['x-r0-enclave-host', ['', 'inference.tinfoil.sh', 'evil.example', 'router-999.tinfoil.sh']],
  ['payment-signature', ['', 'e30=', 'not base64!', btoa(JSON.stringify({ x402Version: 2, payload: {} }))]],
  ['x-signing-algo', ['ed25519', 'ecdsa', '']],
];
function body(r: ReturnType<typeof rng>): Uint8Array {
  const kinds = [
    () => new Uint8Array(0),
    () => randomBytes(r.int(2000)),
    () => new TextEncoder().encode(JSON.stringify({ requests: Array.from({ length: r.int(30) }, () => r.pick(['', 'AAAA', 'x'.repeat(r.int(500)), 123 as any])) })),
    () => new TextEncoder().encode(JSON.stringify({ v: 1, kind: 'r0-answer-receipt', model: r.pick(['demo/llama-sim', 'x', 7]), contentHash: r.pick(['a'.repeat(64), 'zz', null]), measurement: 'm'.repeat(r.int(3000)) })),
    () => new TextEncoder().encode(JSON.stringify({ model: 'demo/llama-sim', stream: true, encrypted_request: r.pick(['', 'zz', 'AA'.repeat(r.int(100))]) })),
    () => new TextEncoder().encode(r.pick(['{', '[]', 'null', '"x"', '{"requests":null}', '{"__proto__":{"a":1}}', '{"constructor":{"prototype":{}}}'])),
  ];
  return r.pick(kinds)();
}
function request(r: ReturnType<typeof rng>): { method: string; path: string; headers: Record<string, string>; body: Uint8Array } {
  const headers: Record<string, string> = {};
  for (const [k, vals] of HEADERS) if (r.next() < 0.4) headers[k] = r.pick(vals);
  const q = r.pick(QUERIES);
  return { method: r.pick(['GET', 'POST', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD']), path: r.pick(PATHS) + (q ? '?' + q : ''), headers, body: body(r) };
}

let handle: (r: Req) => Promise<Res>;
let f: typeof fetch, cfg: any;
beforeAll(async () => {
  setLogSink(() => {});
  const up = await MockUpstream.create(0);
  const issuer = await CreditIssuer.create();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0fuzz-'));
  const book = new ReceiptBook(dir, ('0x' + bytesToHex(randomBytes(32))) as any, () => ({ writable: false } as any), bytesToHex(randomBytes(32)));
  const watch = new StatusWatch(up, path.join(dir, 'status.json'));
  const fac = { async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } as any; }, async verify() { return { isValid: false, invalidReason: 'x' } as any; }, async settle() { return { success: false } as any; } };
  const pay = createPayments(issuer, { payTo: '0x' + '11'.repeat(20), network: 'eip155:84532', facilitator: fac as any });
  const app = createApp({ upstream: up, issuer, gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 1_000_000, maxBody: 1_500_000,
    fetchImpl: (async () => new Response('{}', { status: 503 })) as any,
    extraRoutes: { ...book.routes(), ...watch.routes(), ...pay.routes } });
  handle = app.handle;
  f = inProcessFetch(app.handle, 'fuzzer');
  cfg = await (await f('/api/config')).json();
});

async function timed<T>(p: Promise<T>, ms = 3000): Promise<T> {
  let t: any;
  try { return await Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })]); } finally { clearTimeout(t); }
}

describe(`gateway fuzz (seed ${SEED}, ${ITERS} requests each)`, () => {
  it('direct requests: never a 500, never hangs', async () => {
    const r = rng(SEED);
    const bad: string[] = [];
    for (let i = 0; i < ITERS; i++) {
      const q = request(r);
      const u = new URL(q.path, 'http://gw');
      const res = await timed(handle({ method: q.method, path: u.pathname, query: u.searchParams, headers: q.headers, body: q.body, ip: '198.18.0.' + r.int(255), via: 'direct' }));
      if (res.status >= 500 && res.status !== 502 && res.status !== 503) bad.push(`${q.method} ${q.path} -> ${res.status}`);
      if (res.stream) { try { for await (const _ of res.stream) { /* drain */ } } catch { /* stream errors are reported in-band */ } }
    }
    expect(bad).toEqual([]);
  });

  it('requests inside OHTTP: never a 500, never hangs', async () => {
    const r = rng(SEED + 1);
    const o = { relayUrl: 'http://gw/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f };
    const bad: string[] = [];
    for (let i = 0; i < Math.max(30, ITERS / 3); i++) {
      const q = request(r);
      const res = await timed(ohttpFetch(o, q.method, q.path, Object.entries(q.headers), q.body));
      await collect(res.body).catch(() => undefined);
      if (res.status >= 500 && res.status !== 502 && res.status !== 503) bad.push(`${q.method} ${q.path} -> ${res.status}`);
    }
    expect(bad).toEqual([]);
  });
});
