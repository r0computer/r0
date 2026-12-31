// R0_SIDECAR: a path handed on to another local process; the gateway itself is untouched when that process is down.
import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseSidecars, sidecarFor } from '../src/sidecar.ts';
import { startHttp } from '../src/http.ts';

const listen = (s: http.Server) => new Promise<number>((ok) => s.listen(0, '127.0.0.1', () => ok((s.address() as AddressInfo).port)));
const servers: http.Server[] = [];
afterAll(() => servers.forEach((s) => s.close()));

describe('parseSidecars', () => {
  it('reads path=127.0.0.1:port pairs and drops the /api nginx adds', () => {
    expect(parseSidecars('/api/x=127.0.0.1:8096')).toEqual([{ prefix: '/x', host: '127.0.0.1', port: 8096 }]);
    expect(parseSidecars('/api/x=127.0.0.1:8096, /y=localhost:9000')).toEqual([{ prefix: '/x', host: '127.0.0.1', port: 8096 }, { prefix: '/y', host: '127.0.0.1', port: 9000 }]);
  });
  it('accepts nothing but loopback targets and plain paths; empty by default', () => {
    expect(parseSidecars(undefined)).toEqual([]);
    expect(parseSidecars('')).toEqual([]);
    for (const bad of ['/x=10.0.0.1:8096', '/x=example.com:80', 'x=127.0.0.1:8096', '/x=127.0.0.1:80', '/x/../y=127.0.0.1:8096', '/x=127.0.0.1']) expect(parseSidecars(bad), bad).toEqual([]);
  });
  it('takes a larger body and a longer wait per entry, within 8 MB and 60 s', () => {
    expect(parseSidecars('/api/m=127.0.0.1:8097;body=3m;wait=30s')).toEqual([{ prefix: '/m', host: '127.0.0.1', port: 8097, body: 3 * 1024 * 1024, wait: 30_000 }]);
    expect(parseSidecars('/x=127.0.0.1:8096;body=64k, /y=127.0.0.1:8097')).toEqual([{ prefix: '/x', host: '127.0.0.1', port: 8096, body: 65536 }, { prefix: '/y', host: '127.0.0.1', port: 8097 }]);
    expect(parseSidecars('/api/m=127.0.0.1:8097;wait=30s;key=0123456789abcdef0123456789abcdef')).toEqual([{ prefix: '/m', host: '127.0.0.1', port: 8097, wait: 30_000, key: '0123456789abcdef0123456789abcdef' }]);
    for (const bad of ['/x=127.0.0.1:8096;key=short', '/x=127.0.0.1:8096;key=not hex!', '/x=127.0.0.1:8096;body=9m', '/x=127.0.0.1:8096;wait=61s', '/x=127.0.0.1:8096;wait=0s', '/x=127.0.0.1:8096;host=evil', '/x=127.0.0.1:8096;body=0']) expect(parseSidecars(bad), bad).toEqual([]);
  });
  it('matches the prefix and below it, nothing else', () => {
    const l = parseSidecars('/api/x=127.0.0.1:8096');
    expect(sidecarFor(l, '/x')).toBeTruthy(); expect(sidecarFor(l, '/x/state')).toBeTruthy();
    expect(sidecarFor(l, '/xy')).toBeUndefined(); expect(sidecarFor(l, '/config')).toBeUndefined();
  });
});

describe('the proxy', async () => {
  const seen: any[] = [];
  const up = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      seen.push({ url: req.url, caller: req.headers['x-r0-caller'], body: b, cookie: req.headers.cookie, sig: req.headers['x-r0-sig'], auth: req.headers.authorization, key: req.headers['x-r0-key'] });
      if (req.url?.startsWith('/slow')) { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"slow":true}'); }, 4500); return; }
      if (req.url?.startsWith('/live')) { res.writeHead(200, { 'content-type': 'text/event-stream', 'access-control-allow-origin': 'https://r0.computer' }); res.write('event: a\ndata: 1\n\n'); setTimeout(() => { res.write('event: b\ndata: 2\n\n'); res.end(); }, 300); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': 'https://r0.computer' }); res.end(JSON.stringify({ ok: true, url: req.url }));
    });
  });
  servers.push(up);
  const upPort = await listen(up);
  const gone = http.createServer(); const downPort = await listen(gone); await new Promise((ok) => gone.close(ok));
  const gwHandle = async () => ({ status: 200, body: { gateway: true }, headers: { 'content-type': 'application/json' } });
  const gw = startHttp(gwHandle as any, { port: 0, host: '127.0.0.1', maxBody: 1000, trustProxy: true, sidecars: parseSidecars(`/api/x=127.0.0.1:${upPort},/api/down=127.0.0.1:${downPort},/api/big=127.0.0.1:${upPort};body=3m;wait=10s,/api/open=127.0.0.1:${upPort};key=00112233445566778899aabbccddeeff`) });
  servers.push(gw);
  await new Promise((ok) => gw.once('listening', ok));
  const base = `http://127.0.0.1:${(gw.address() as AddressInfo).port}`;

  it('hands the path on without its prefix, with the query, the caller and the body; no cookies', async () => {
    const r = await fetch(`${base}/x/agents?key=k`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9', cookie: 'a=b' }, body: '{"a":1}' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, url: '/agents?key=k' });
    expect(seen.at(-1)).toMatchObject({ url: '/agents?key=k', caller: '203.0.113.9', body: '{"a":1}', cookie: undefined });
    expect(r.headers.get('access-control-allow-origin')).toBe('https://r0.computer');
  });
  it('leaves every other path to the gateway', async () => {
    expect(await (await fetch(`${base}/config`)).json()).toEqual({ gateway: true });
  });
  it('refuses a body over 32 KB', async () => {
    const r = await fetch(`${base}/x/agents`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(33 * 1024) });
    expect(r.status).toBe(413);
  });
  it('an entry with body= takes more, and still stops above it', async () => {
    expect((await fetch(`${base}/big/send`, { method: 'POST', body: 'x'.repeat(2 * 1024 * 1024) })).status).toBe(200);
    expect(seen.at(-1).body.length).toBe(2 * 1024 * 1024);
    expect((await fetch(`${base}/big/send`, { method: 'POST', body: 'x'.repeat(3 * 1024 * 1024 + 1) })).status).toBe(413);
  });
  it('an entry with wait= lets an answer come late (a long poll); without it 3 s of silence end the call', async () => {
    const r = await fetch(`${base}/big/slow`);
    expect(await r.json()).toEqual({ slow: true });
    expect((await fetch(`${base}/x/slow`)).status).toBe(503);
  }, 15_000);
  it('an entry with key= sets x-r0-key on every request, preflights included; others pass the caller\'s own', async () => {
    await fetch(`${base}/open/health`, { method: 'OPTIONS', headers: { origin: 'https://r0.computer', 'access-control-request-method': 'POST' } });
    expect(seen.at(-1)).toMatchObject({ url: '/health', key: '00112233445566778899aabbccddeeff' });
    await fetch(`${base}/open/health`, { headers: { 'x-r0-key': 'mine' } }); expect(seen.at(-1)?.key).toBe('00112233445566778899aabbccddeeff');
    await fetch(`${base}/x/health`, { headers: { 'x-r0-key': 'mine' } }); expect(seen.at(-1)?.key).toBe('mine');
  });
  it('passes the caller\'s x-r0-* headers on, but never its own x-r0-caller, cookies or authorization', async () => {
    await fetch(`${base}/x/letters`, { headers: { 'x-r0-sig': 'abc', 'x-r0-caller': '1.2.3.4', 'x-forwarded-for': '203.0.113.7', authorization: 'Bearer t' } });
    expect(seen.at(-1)).toMatchObject({ sig: 'abc', caller: '203.0.113.7', auth: undefined });
  });
  it('streams a live stream as it comes', async () => {
    const r = await fetch(`${base}/x/live`, { headers: { accept: 'text/event-stream' } });
    expect(r.headers.get('content-type')).toBe('text/event-stream');
    expect(r.headers.get('x-accel-buffering')).toBe('no');
    expect(await r.text()).toBe('event: a\ndata: 1\n\nevent: b\ndata: 2\n\n');
  });
  it('says 503 at once when the process is down, and the gateway goes on', async () => {
    const t0 = Date.now();
    const r = await fetch(`${base}/down/state`);
    expect(r.status).toBe(503);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(await (await fetch(`${base}/config`)).json()).toEqual({ gateway: true });
  });
});
