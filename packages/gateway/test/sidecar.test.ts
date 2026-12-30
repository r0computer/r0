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
      seen.push({ url: req.url, caller: req.headers['x-r0-caller'], body: b, cookie: req.headers.cookie });
      if (req.url?.startsWith('/live')) { res.writeHead(200, { 'content-type': 'text/event-stream', 'access-control-allow-origin': 'https://r0.computer' }); res.write('event: a\ndata: 1\n\n'); setTimeout(() => { res.write('event: b\ndata: 2\n\n'); res.end(); }, 300); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': 'https://r0.computer' }); res.end(JSON.stringify({ ok: true, url: req.url }));
    });
  });
  servers.push(up);
  const upPort = await listen(up);
  const gone = http.createServer(); const downPort = await listen(gone); await new Promise((ok) => gone.close(ok));
  const gwHandle = async () => ({ status: 200, body: { gateway: true }, headers: { 'content-type': 'application/json' } });
  const gw = startHttp(gwHandle as any, { port: 0, host: '127.0.0.1', maxBody: 1000, trustProxy: true, sidecars: parseSidecars(`/api/x=127.0.0.1:${upPort},/api/down=127.0.0.1:${downPort}`) });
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
