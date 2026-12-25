import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRelay, relayCli, checkAppDir, mirrorApp, TRIAL_REFUSED, USAGE } from '../src/relay.ts';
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
    const trial = await fetch(base + '/api/credits/shielded-trial', { method: 'POST', body: '{}' });
    expect(trial.status).toBe(403); // was a bare 404, and the app then said "used up"
    expect((await trial.json()).error).toBe(TRIAL_REFUSED);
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

describe('U-relaystop: a relay that stays up and passes Stop on', () => {
  const start = async (o: Partial<Parameters<typeof createRelay>[0]>, gw = 'http://127.0.0.1:9') => {
    const relay = createRelay({ gateway: gw, ...o }), s = http.createServer((q, r) => { relay.handle(q, r); });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return { s, at: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
  };
  it('ends the request to the gateway when the user stops, but always finishes a purchase', async () => {
    const ends: string[] = [];
    const gw = http.createServer((q, s) => {
      q.resume(); let n = 0;
      s.writeHead(200, { 'content-type': 'message/ohttp-chunked-res' }); s.write('first');
      const t = setInterval(() => { s.write('more'); if (++n > 20) s.end(); }, 20);
      s.on('close', () => { clearInterval(t); ends.push(`${q.url} ${s.writableFinished ? 'finished' : 'stopped'}`); });
    });
    await new Promise<void>((r) => gw.listen(0, '127.0.0.1', r));
    const { s, at } = await start({}, `http://127.0.0.1:${(gw.address() as AddressInfo).port}`);
    try {
      for (const p of ['/api/relay', '/api/credits/buy']) {
        const ac = new AbortController(), r = await fetch(at + p, { method: 'POST', body: 'x', signal: ac.signal });
        await r.body!.getReader().read(); ac.abort();
        const want = ends.length + 1;
        for (let i = 0; i < 100 && ends.length < want; i++) await new Promise((r2) => setTimeout(r2, 20));
      }
      expect(ends).toEqual(['/gateway stopped', '/credits/buy finished']);
    } finally { s.close(); gw.closeAllConnections(); gw.close(); }
  });
  it('an unreadable file and a broken address are answered, and the process goes on', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-relay-bad-'));
    fs.writeFileSync(path.join(dir, 'index.html'), 'shell'); fs.writeFileSync(path.join(dir, 'locked.js'), 'x'); fs.chmodSync(path.join(dir, 'locked.js'), 0);
    const { s, at } = await start({ appDir: dir });
    try {
      if (process.getuid?.() !== 0) expect((await fetch(at + '/locked.js')).status).toBe(404);
      expect((await fetch(at + '/%zz')).status).toBe(400);
      expect(await (await fetch(at + '/')).text()).toBe('shell');
    } finally { s.close(); fs.rmSync(dir, { recursive: true }); }
  });
  it('behind a proxy, counts by the address the proxy added, not by one the client made up', async () => {
    const { s, at } = await start({ trustProxy: true, limitPerMin: 2, fetchImpl: (async () => new Response('{}')) as any });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await fetch(at + '/api/health', { headers: { 'x-forwarded-for': `10.0.0.${i}, 198.51.100.7` } })).status);
      expect(codes).toEqual([200, 200, 429, 429]);
    } finally { s.close(); }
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

describe('NIGHT-4d: the relay command line says what is wrong, in words', () => {
  const run = async (argv: string[], env: Record<string, string | undefined> = {}) => {
    const out: string[] = [], err: string[] = [];
    const r = await relayCli(argv, env, (x) => out.push(x), (x) => err.push(x));
    return { r, out: out.join('\n'), err: err.join('\n') };
  };
  it('help prints the usage; an unknown word or a stray option no longer starts a relay', async () => {
    for (const h of ['help', '--help', '-h']) { const x = await run([h]); expect(x.r).toBe(0); expect(x.out).toBe(USAGE); }
    for (const a of ['--port=9000', 'mirorr', 'start']) { const x = await run([a]); expect(x.r).toBe(2); expect(x.err).toContain(`Unknown command "${a}"`); }
  });
  it('mirror: a root that is not 64 hex is refused before anything is fetched; extra words too', async () => {
    let x = await run(['mirror', '/tmp/x', 'deadbeef']); expect(x.r).toBe(2); expect(x.err).toMatch(/is not a root hash \(64 hex/);
    x = await run(['mirror', '/tmp/x', 'a'.repeat(64), 'more']); expect(x.r).toBe(2); expect(x.err).toMatch(/^usage:/);
    x = await run(['mirror']); expect(x.r).toBe(2);
  });
  it('bad PORT or limit: a sentence, not a stack trace', async () => {
    expect((await run([], { PORT: 'abc' })).err).toBe('PORT=abc is not a port number (0 to 65535).');
    expect((await run([], { PORT: '70000' })).r).toBe(2);
    expect((await run([], { R0_RELAY_LIMIT: 'lots' })).err).toMatch(/R0_RELAY_LIMIT=lots is not a number/);
  });
  it('a port in use: says so and returns 1 (the start line is written only once it listens)', async () => {
    const a = await run([], { PORT: '0' }); const srv = a.r as http.Server;
    try {
      expect(a.out).toMatch(/"event":"relay_start"/);
      const port = (srv.address() as AddressInfo).port;
      const b = await run([], { PORT: String(port) });
      expect(b.r).toBe(1);
      expect(b.err).toBe(`Port ${port} on 127.0.0.1 is already in use (another relay?). Stop it, or pick another one with PORT=...`);
      expect(b.out).not.toMatch(/relay_start/);
    } finally { srv.close(); }
  });
  it('R0_APP_DIR: refused when it holds no copy or a changed file; a good copy starts and names its root', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-appdir-'));
    let x = await run([], { PORT: '0', R0_APP_DIR: path.join(dir, 'none') });
    expect(x.r).toBe(1); expect(x.err).toMatch(/holds no app copy \(no build-manifest\.json\)\. Make a fresh copy: node r0-relay\.mjs mirror /);
    const files: Record<string, Uint8Array> = { '/index.html': new TextEncoder().encode('<!doctype html>app'), '/assets/a.js': new TextEncoder().encode('x()') };
    const { createHash } = await import('node:crypto');
    const h = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
    const list = Object.fromEntries(Object.entries(files).map(([p, b]) => [p, h(b)]));
    const root = h(new TextEncoder().encode(Object.keys(list).sort().map((p) => `${list[p]}  ${p}\n`).join('')));
    const site = (async (u: any) => { const p = new URL(String(u)).pathname; return p === '/build-manifest.json' ? new Response(JSON.stringify({ root, commit: 'c', files: list })) : new Response(files[p === '/' ? '/index.html' : p] as any); }) as typeof fetch;
    const copy = path.join(dir, 'app');
    await mirrorApp('https://app.example', copy, site);
    expect(checkAppDir(copy)).toEqual({ root, files: 2 });
    const ok = await run([], { PORT: '0', R0_APP_DIR: copy });
    try { expect(ok.out).toContain(`"app":{"root":"${root}","files":2}`); } finally { (ok.r as http.Server).close(); }
    fs.appendFileSync(path.join(copy, 'assets/a.js'), ';steal()');
    x = await run([], { PORT: '0', R0_APP_DIR: copy });
    expect(x.r).toBe(1); expect(x.err).toMatch(/assets\/a\.js was changed after the copy was made/);
    fs.rmSync(path.join(copy, 'assets/a.js'));
    expect(() => checkAppDir(copy)).toThrow(/assets\/a\.js is missing/);
  });
});

