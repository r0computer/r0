// Fuzzing the third-party relay (SA-relayfuzz): routes, methods, headers, bodies, static paths and the mirror's manifest.
// Invariants: every request gets an answer and the process stays up; only the allowed gateway paths are asked, with
// only the allowed headers (never the client's address, cookies or other headers); no file outside the app folder is
// ever served; the mirror never writes outside its target folder, whatever the manifest says.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createRelay, mirrorApp } from '../src/relay.ts';

const ITERS = Number(process.env.FUZZ_ITERS ?? 400);
const SEED = Number(process.env.FUZZ_SEED ?? 20261224);
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T,>(a: T[]) => a[int(a.length)];
  return { next, int, pick };
}

const SECRET_OUTSIDE = 'outside-the-app-folder-7f3a';
const ALLOWED_UP = new Set(['/gateway', '/config', '/registry', '/receipts/proof', '/receipts/batches', '/ohttp-keys', '/ohttp-keys-ext', '/health', '/status', '/credits/buy']);
const ALLOWED_UP_HEADERS = new Set(['content-type', 'payment-signature', 'x-payment']);
const PATHS = ['/api/relay', '/api/config', '/api/registry', '/api/receipts/proof', '/api/receipts/batches', '/api/ohttp-keys', '/api/health', '/api/status',
  '/api/credits/buy', '/api/credits/free', '/api/v1/chat', '/api/gateway', '/api/', '/api', '/', '/index.html', '/assets/a.js', '/assets/', '/../secret.txt',
  '/%2e%2e/secret.txt', '/assets/%2e%2e/%2e%2e/secret.txt', '/%2e%2e%2fsecret.txt', '/..%5csecret.txt', '/%00', '/a%00b', '/%E0%A4%A', '/%', '//x', '///api/relay',
  '/api/relay/', '/API/relay', '/api/relay?x=1', '/api/config?../../x', '/api/./config', '/api/config/../credits/free', '/api/receipts/proof?id=%00', '/assets/../../secret.txt',
  `/${'a'.repeat(5000)}`, '/.', '/..', '/assets/a.js/', '/assets/a.js%00.html', '/api/../../secret.txt', '/@x', '/?', '/#x', '/api/relay#frag'];
const METHODS = ['GET', 'POST', 'HEAD', 'PUT', 'DELETE', 'OPTIONS', 'PATCH', 'CONNECT_X', 'get'];
const CTYPES = ['message/ohttp-req', 'MESSAGE/OHTTP-REQ; x=1', 'message/ohttp-chunked-req', 'application/json', '', 'text/plain', ';;;', 'message/ohttp-req\t'];

let srv: http.Server, port = 0, tmp = '', appDir = '';
const upCalls: { url: string; headers: Record<string, string> }[] = [];
let upMode = 0;
const relayCounts: { relayed: number; proxied: number; refused: number }[] = [];

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-relayfuzz-'));
  appDir = path.join(tmp, 'app');
  fs.mkdirSync(path.join(appDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><title>r0</title>');
  fs.writeFileSync(path.join(appDir, 'assets', 'a.js'), 'export const a = 1;');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), SECRET_OUTSIDE);
  fs.writeFileSync(path.join(tmp, 'app-secret.txt'), SECRET_OUTSIDE); // a sibling whose name starts like the app folder's
  // The gateway stand-in answers in several bad ways too: throws, slow, odd status, a body that errors halfway.
  const gw = (async (u: any, init: any = {}) => {
    upCalls.push({ url: String(u), headers: { ...(init.headers ?? {}) } });
    const m = upMode % 6;
    if (m === 1) throw new TypeError('fetch failed');
    if (m === 2) return new Response(null, { status: 204 });
    if (m === 3) return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.error(new Error('cut')); } }), { status: 200 });
    if (m === 4) return new Response('{"a":1}', { status: 402, headers: { 'payment-required': 'x', 'set-cookie': 'gw=1', 'x-internal': 'no' } });
    if (m === 5) return new Response(new Uint8Array(70_000), { status: 200, headers: { 'content-type': 'message/ohttp-res' } });
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const relay = createRelay({ gateway: 'http://gw/api/', fetchImpl: gw, appDir, limitPerMin: 1_000_000, maxBody: 50_000, trustProxy: true });
  relayCounts.push(relay.counts);
  srv = http.createServer((q, s) => { relay.handle(q, s); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  port = (srv.address() as AddressInfo).port;
});
afterAll(() => { srv?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

/** A raw HTTP/1.1 request, so paths and headers reach the relay as written. Resolves with the raw answer ('' if the socket closed with none). */
function raw(head: string, body: Uint8Array, closeEarly: boolean): Promise<string> {
  return new Promise((ok) => {
    const s = net.connect(port, '127.0.0.1');
    const parts: Buffer[] = [];
    const t = setTimeout(() => { s.destroy(); ok('TIMEOUT'); }, 4000);
    s.on('data', (d: Buffer) => { parts.push(d); if (closeEarly) s.destroy(); });
    let reset = false;
    s.on('error', (e: any) => { if (e?.code === 'ECONNRESET' || e?.code === 'EPIPE') reset = true; });
    s.on('close', () => { clearTimeout(t); const o = Buffer.concat(parts).toString('latin1'); ok(o || (reset ? 'RESET' : '')); });
    s.write(head);
    if (body.length) s.write(body);
    // No half-close: real clients keep their side open until the answer is in (Connection: close ends it). A client
    // that half-closes early can lose an answer Node has not written yet (Node's behaviour, not the relay's).
    if (closeEarly) setTimeout(() => s.destroy(), 5);
  });
}

describe('relay fuzz', () => {
  it(`random requests (${ITERS}, seed ${SEED}) always get an answer, ask only allowed paths with allowed headers, never leak files`, async () => {
    const r = rng(SEED);
    let answered = 0;
    for (let i = 0; i < ITERS; i++) {
      upMode = r.int(6);
      let p = r.pick(PATHS);
      if (r.next() < 0.3) { const c = p.split(''); for (let k = r.int(3); k >= 0; k--) c.splice(r.int(c.length + 1), r.int(2), String.fromCharCode(r.pick([0x2e, 0x2f, 0x25, 0x5c, 0x3f, 0x23, 0x41 + r.int(26), 0x30 + r.int(10)]))); p = c.join(''); }
      if (!p.startsWith('/')) p = '/' + p;
      const method = r.pick(METHODS);
      const bodyLen = r.pick([0, 1, 10, 1000, 49_999, 50_001, 64_001, 120_000]);
      const body = new Uint8Array(bodyLen).map(() => r.int(256));
      const hdr: string[] = [`Host: relay`, `Cookie: sid=client-cookie`, `Authorization: Bearer client-token`, `X-Forwarded-For: 203.0.113.${r.int(255)}, 198.51.100.7`, `X-Real-IP: 203.0.113.9`, `User-Agent: fuzz-client`];
      const ct = r.pick(CTYPES); if (ct) hdr.push(`Content-Type: ${ct}`);
      if (r.next() < 0.3) hdr.push(`Payment-Signature: sig-${r.int(1e6)}`);
      if (r.next() < 0.2) hdr.push(`X-Payment: pay-${r.int(1e6)}`);
      const chunked = r.next() < 0.2;
      let payload = body;
      if (chunked) { hdr.push('Transfer-Encoding: chunked'); payload = new Uint8Array(Buffer.concat([Buffer.from(bodyLen.toString(16) + '\r\n'), Buffer.from(body), Buffer.from('\r\n0\r\n\r\n')])); }
      else if (r.next() < 0.9) hdr.push(`Content-Length: ${bodyLen}`);
      hdr.push('Connection: close');
      const closeEarly = r.next() < 0.1;
      const before = upCalls.length;
      const out = await raw(`${method} ${p} HTTP/1.1\r\n${hdr.join('\r\n')}\r\n\r\n`, payload, closeEarly);
      expect(out, `${method} ${p}`).not.toBe('TIMEOUT');
      // A route that answers without reading a body (static files, refusals) lets Node close the socket while this
      // client is still writing; the kernel then drops the answer with a reset. Only allowed when there was a body.
      if (!closeEarly && !(out === 'RESET' && bodyLen > 0)) { expect(out.startsWith("HTTP/1.1 "), `${method} ${p} len=${bodyLen} chunked=${chunked} hdr=${hdr.join("|")}: [${out.slice(0, 80)}]`).toBe(true); answered++; }
      expect(out).not.toContain(SECRET_OUTSIDE);
      expect(out.toLowerCase()).not.toContain('set-cookie');
      expect(out.toLowerCase()).not.toContain('x-internal');
      for (const c of upCalls.slice(before)) {
        const u = new URL(c.url);
        expect(u.origin + '/api', c.url).toBe('http://gw/api');
        expect(ALLOWED_UP.has(u.pathname.slice(4)), c.url).toBe(true);
        for (const k of Object.keys(c.headers)) expect(ALLOWED_UP_HEADERS.has(k.toLowerCase()), `${c.url} header ${k}`).toBe(true);
        expect(JSON.stringify(c.headers)).not.toMatch(/203\.0\.113|198\.51\.100|client-cookie|client-token|fuzz-client/);
      }
    }
    expect(answered).toBeGreaterThan(ITERS * 0.8);
    // still up and still answering after everything
    const ok = await raw('GET /api/health HTTP/1.1\r\nHost: relay\r\nConnection: close\r\n\r\n', new Uint8Array(), false);
    expect(ok.startsWith('HTTP/1.1 ')).toBe(true);
  }, 120_000);

  it('the mirror never writes outside its folder, whatever the manifest says', async () => {
    const r = rng(SEED ^ 0x5eed);
    const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
    const BAD = ['/../escape.txt', '/a/../../escape.txt', '/..', '/.', '//escape.txt', '/a//b', '/./a', '/a/./b', '/assets/../../escape.txt', '/\u0000', '/a\\..\\..\\escape.txt',
      '/build-manifest.json', '/a', '/a/b', '/index.html', '/assets/x.js', '/%2e%2e/escape.txt', '/ok.txt', '/' + 'd/'.repeat(40) + 'deep.txt', '/__proto__', '/constructor', '..', 'escape.txt', '/~', '/-'];
    const root = path.join(tmp, 'mirror-root');
    fs.mkdirSync(root, { recursive: true });
    const before = new Set(fs.readdirSync(tmp));
    for (let i = 0; i < Math.max(60, ITERS / 4); i++) {
      const n = 1 + r.int(5);
      const files: Record<string, string> = {}, bodies: Record<string, string> = {};
      for (let k = 0; k < n; k++) { const p = r.pick(BAD); bodies[p] = `body-${i}-${k}`; files[p] = r.next() < 0.9 ? sha(bodies[p]) : 'f'.repeat(64); }
      const paths = Object.keys(files).sort();
      const m = { root: r.next() < 0.85 ? sha(paths.map((p) => `${files[p]}  ${p}\n`).join('')) : '0'.repeat(64), commit: 'x', files };
      const f = (async (u: any) => {
        const s = String(u).replace('http://origin', '');
        if (s === '/build-manifest.json') return new Response(JSON.stringify(m));
        const key = s === '/' ? '/index.html' : s;
        return key in bodies ? new Response(bodies[key]) : new Response('nope', { status: 404 });
      }) as typeof fetch;
      const dir = path.join(root, `m${i}`);
      await mirrorApp('http://origin', dir, f).catch(() => {});
      expect(new Set(fs.readdirSync(tmp)), `round ${i}: ${paths.join(' ')}`).toEqual(before);
      expect(fs.readdirSync(root).every((d) => /^m\d+(\.partial)?$/.test(d)), `round ${i}: ${fs.readdirSync(root).join(' ')}`).toBe(true);
      expect(fs.existsSync(path.join(root, 'escape.txt'))).toBe(false);
    }
  }, 60_000);
});

describe('relay limiter (SA-relayfuzz)', () => {
  it('counts an IPv6 /64 as one key and IPv4 per address', async () => {
    const { limitKey } = await import('../src/relay.ts');
    expect(limitKey('2001:db8:1:2::5')).toBe(limitKey('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'));
    expect(limitKey('2001:db8:1:2::5')).not.toBe(limitKey('2001:db8:1:3::5'));
    expect(limitKey('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(limitKey('198.51.100.7')).not.toBe(limitKey('198.51.100.8'));
    expect(limitKey('fe80::1%eth0')).toBe(limitKey('fe80::2'));
    expect(limitKey('?')).toBe('?');
  });
  it('a /64 cannot get around the limit by changing addresses', async () => {
    const { Limiter } = await import('../src/relay.ts');
    const l = new Limiter(3);
    const ok = [0, 1, 2, 3, 4].map((i) => l.ok(`2001:db8:1:2::${i + 1}`));
    expect(ok).toEqual([true, true, true, false, false]);
    expect(l.ok('2001:db8:1:3::1')).toBe(true);
  });
  it('stays bounded and cheap with many keys, and makes room again once entries expire', async () => {
    const { Limiter } = await import('../src/relay.ts');
    let t = 1_000_000;
    const l = new Limiter(5, 60_000, 1000, () => t);
    for (let i = 0; i < 1000; i++) expect(l.ok(`10.0.${i >> 8}.${i & 255}`)).toBe(true);
    expect(l.size).toBe(1000);
    expect(l.ok('10.9.9.9')).toBe(false); // full: a new key waits, memory stays bounded
    expect(l.ok('10.0.0.1')).toBe(true); // known keys still count as before
    t += 60_001;
    expect(l.ok('10.9.9.9')).toBe(true); // the old window is swept, room again
    expect(l.size).toBe(1);
  });
});
