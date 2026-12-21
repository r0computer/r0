import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRelay } from '../src/relay.ts';
import { createApp } from '../../gateway/src/app.ts';
import { MockUpstream } from '../../gateway/src/upstream/mock.ts';
import { CreditIssuer } from '../../gateway/src/credits.ts';
import { loadOrCreateGatewayKey } from '../../gateway/src/ohttpLayer.ts';
import { setLogSink } from '../../gateway/src/log.ts';
import { inProcessFetch } from '../../gateway/test/helpers.ts';
import { ohttpJson, privateChat } from '../../attest/src/client.ts';
import { prepareToken } from '../../attest/src/credits.ts';
import { verifyMockReport } from '../../attest/src/mock.ts';
import { newNonce } from '../../attest/src/near.ts';
import { b64url, b64urlDecode } from '../../attest/src/bytes.ts';

const SECRET = 'meet me at the north gate at nine';
const seen: { url: string; headers: Record<string, string> }[] = [];
const logs: string[] = [];
let srv: http.Server, base = '', gwFetch: typeof fetch, cfg: any, appDir = '';

beforeAll(async () => {
  setLogSink((l) => logs.push(l));
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_500_000 });
  gwFetch = inProcessFetch(app.handle, 'relay-operator-ip');
  const spy = (async (u: any, init: any = {}) => { seen.push({ url: String(u), headers: { ...(init.headers ?? {}) } }); return gwFetch(u, init); }) as typeof fetch;
  appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-relay-app-'));
  fs.mkdirSync(path.join(appDir, 'assets'));
  fs.writeFileSync(path.join(appDir, 'index.html'), '<!doctype html><title>r0</title>');
  fs.writeFileSync(path.join(appDir, 'assets', 'a.js'), 'export const a = 1;');
  const relay = createRelay({ gateway: 'http://gw/api', fetchImpl: spy, appDir, limitPerMin: 8 });
  srv = http.createServer((q, s) => { relay.handle(q, s); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  cfg = await (await fetch(base + '/api/config', { headers: { 'x-forwarded-for': '198.51.100.9', cookie: 'a=b' } })).json();
});
afterAll(() => { srv.close(); fs.rmSync(appDir, { recursive: true }); });

describe('third-party relay', () => {
  it('proxies public config without the client IP or headers', () => {
    expect(cfg.gatewayKeyConfigs).toMatch(/^[0-9a-f]+$/);
    const c = seen.find((s) => s.url.endsWith('/config'))!;
    expect(Object.keys(c.headers)).toEqual([]);
  });

  it('a full encrypted chat goes through the relay; the gateway sees only an opaque blob', async () => {
    const o = { relayUrl: base + '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs };
    const model = cfg.models[0].id, nonce = newNonce();
    const v = verifyMockReport((await ohttpJson(o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
    expect(v.state).toBe('demo');
    const pend = [await prepareToken(b64urlDecode(cfg.issuerKey))];
    const j = await (await gwFetch('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) })).json();
    const credits = [await pend[0].finalize(b64urlDecode(j.responses[0]))];
    let text = '';
    for await (const ev of privateChat(o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: SECRET }], credits })) if (ev.delta) text += ev.delta;
    expect(text).toMatch(/demo mode/);
    const relayed = seen.filter((s) => s.url.endsWith('/gateway'));
    expect(relayed.length).toBe(2);
    for (const r of relayed) expect(r.headers).toEqual({ 'content-type': 'message/ohttp-chunked-req' });
    expect(logs.join('\n')).not.toMatch(/north gate|198\.51\.100\.9/);
  });

  it('plain RFC 9458 messages pass as such (item 125): a whole chat, answered as message/ohttp-res', async () => {
    const o = { relayUrl: base + '/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, plain: true };
    const model = cfg.models[0].id, nonce = newNonce();
    const before = seen.length;
    const v = verifyMockReport((await ohttpJson(o, 'GET', `/attest/report?model=${model}&nonce=${nonce}`)).data, nonce, model);
    const pend = [await prepareToken(b64urlDecode(cfg.issuerKey))];
    const j = await (await gwFetch('/api/credits/free', { method: 'POST', body: JSON.stringify({ requests: pend.map((p) => b64url(p.request)) }) })).json();
    const credits = [await pend[0].finalize(b64urlDecode(j.responses[0]))];
    let text = '';
    for await (const ev of privateChat(o, { model, e2eeKey: v.identity!.e2eeKey!, messages: [{ role: 'user', content: SECRET }], credits })) if (ev.delta) text += ev.delta;
    expect(text).toMatch(/demo mode/);
    const relayed = seen.slice(before).filter((s) => s.url.endsWith('/gateway'));
    expect(relayed.length).toBe(2);
    for (const r of relayed) expect(r.headers).toEqual({ 'content-type': 'message/ohttp-req' });
    expect(logs.join('\n')).not.toMatch(/north gate|198\.51\.100\.9/);
  });

  it('refuses free credits, is not an open proxy, and rate-limits per IP', async () => {
    const free = await fetch(base + '/api/credits/free', { method: 'POST', body: '{}' });
    expect(free.status).toBe(403);
    expect((await free.json()).error).toMatch(/not available through a third-party relay/);
    expect((await fetch(base + '/api/v1/chat', { method: 'POST', body: '{}' })).status).toBe(404);
    expect((await fetch(base + '/api/attest/report')).status).toBe(404);
    expect((await fetch(base + '/api/relay')).status).toBe(405);
    const codes: number[] = [];
    for (let i = 0; i < 10; i++) codes.push((await fetch(base + '/api/health')).status);
    expect(codes).toContain(429);
  });

  it('serves the app copy with the right types and never outside its folder', async () => {
    const a = await fetch(base + '/assets/a.js');
    expect(a.headers.get('content-type')).toBe('text/javascript');
    expect(a.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await (await fetch(base + '/#/how')).text()).toMatch(/<title>r0/);
    const raw = await new Promise<string>((res) => {
      http.get({ host: '127.0.0.1', port: Number(base.split(':')[2]), path: '/%2e%2e/%2e%2e/%2e%2e/etc/passwd' }, (r) => { let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => res(`${r.statusCode} ${d}`)); });
    });
    expect(raw).not.toMatch(/root:/);
  });
});

describe('mirror the app', async () => {
  const { mirrorApp } = await import('../src/relay.ts');
  const { createHash } = await import('node:crypto');
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const files: Record<string, string> = { '/index.html': '<!doctype html>', '/assets/a.js': 'export const a = 1;' };
  const manifest = (fs: Record<string, string>) => {
    const h = Object.fromEntries(Object.entries(fs).map(([k, v]) => [k, sha(v)]));
    const lines = Object.keys(h).sort().map((p) => `${h[p]}  ${p}\n`).join('');
    return { root: sha(lines), commit: 'c', files: h };
  };
  const site = (serve: Record<string, string>, m = manifest(files)) => (async (u: string) => {
    const p = new URL(u).pathname;
    if (p === '/build-manifest.json') return new Response(JSON.stringify(m));
    const body = serve[p === '/' ? '/index.html' : p];
    return body === undefined ? new Response('no', { status: 404 }) : new Response(body);
  }) as any;
  it('copies every file after checking it against the manifest root', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-mirror-')) + '/app';
    const r = await mirrorApp('https://x', dir, site(files));
    expect(r.files).toBe(2);
    expect(fs.readFileSync(dir + '/assets/a.js', 'utf8')).toBe(files['/assets/a.js']);
    await expect(mirrorApp('https://x', dir, site(files), 'ff'.repeat(32))).rejects.toThrow(/not the expected/);
  });
  it('refuses a changed file, a manifest that does not add up, and unsafe paths', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-mirror-')) + '/app';
    await expect(mirrorApp('https://x', dir, site({ ...files, '/assets/a.js': 'evil()' }))).rejects.toThrow(/hash does not match/);
    expect(fs.existsSync(dir)).toBe(false);
    const bad = manifest(files); bad.root = '00'.repeat(32);
    await expect(mirrorApp('https://x', dir, site(files, bad))).rejects.toThrow(/root hash/);
    const evil = manifest({ ...files, '/../../etc/x': 'x' });
    await expect(mirrorApp('https://x', dir, site(files, evil))).rejects.toThrow(/unsafe path/);
  });
});
