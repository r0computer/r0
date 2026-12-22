import net from 'node:net';
import { describe, it, expect } from 'vitest';
import { startHttp, PUBLIC_ROUTES } from '../src/http.ts';

describe('CORS allowlist', () => {
  it('allows the Capacitor origin only', async () => {
    const srv = startHttp(async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: { ok: true } }), { port: 0, host: '127.0.0.1', maxBody: 1000, trustProxy: false });
    await new Promise((r) => srv.once('listening', r));
    const port = (srv.address() as any).port;
    const base = `http://127.0.0.1:${port}/config`;
    const pre = await fetch(base, { method: 'OPTIONS', headers: { origin: 'https://localhost', 'access-control-request-method': 'POST' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('https://localhost');
    const ok = await fetch(base, { headers: { origin: 'https://localhost' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://localhost');
    const evil = await fetch(base.replace('/config', '/status'), { headers: { origin: 'https://evil.example' } });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    srv.close();
  });
  it('X3e: any website may call what the client needs, and nothing else; free credits are refused to other websites', async () => {
    let reached = 0;
    const srv = startHttp(async () => { reached++; return { status: 200, headers: { 'content-type': 'application/json' }, body: { ok: true } }; }, { port: 0, host: '127.0.0.1', maxBody: 1000, trustProxy: false });
    await new Promise((r) => srv.once('listening', r));
    const at = `http://127.0.0.1:${(srv.address() as any).port}`, site = 'https://shop.example';
    const acao = async (method: string, path: string, origin = site) => (await fetch(at + path, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': method } })).headers;
    for (const r of PUBLIC_ROUTES) {
      const [m, p] = r.split(' '), h = await acao(m, p);
      expect(h.get('access-control-allow-origin'), r).toBe('*'); expect(h.get('access-control-allow-credentials')).toBeNull();
      expect((await fetch(at + p, { method: m, headers: { origin: site } })).headers.get('access-control-allow-origin')).toBe('*');
    }
    expect((await acao('POST', '/credits/buy')).get('access-control-allow-headers')).toContain('payment-signature');
    for (const [m, p] of [['POST', '/credits/free'], ['GET', '/relay'], ['POST', '/config'], ['POST', '/receipts'], ['POST', '/gateway'], ['GET', '/status']]) expect((await acao(m, p)).get('access-control-allow-origin'), p).toBeNull();
    expect((await acao('POST', '/relay', 'https://localhost')).get('access-control-allow-origin')).toBe('https://localhost');
    // a form-like POST needs no preflight, so it must not reach the counter
    const free = async (h: Record<string, string>) => { const n = reached; const s = (await fetch(at + '/credits/free', { method: 'POST', body: '{}', headers: h })).status; return [s, reached - n]; };
    expect(await free({ origin: site, 'sec-fetch-site': 'cross-site' })).toEqual([403, 0]);
    expect(await free({ origin: site })).toEqual([403, 0]); // an older browser
    expect(await free({ origin: 'null' })).toEqual([403, 0]);
    expect(await free({})).toEqual([200, 1]); // a program
    expect(await free({ origin: 'https://localhost', 'sec-fetch-site': 'cross-site' })).toEqual([200, 1]); // the phone app
    expect(await free({ origin: at, 'sec-fetch-site': 'same-origin' })).toEqual([200, 1]);
    expect(await free({ origin: at })).toEqual([200, 1]);
    // S1-open: the free Shielded trial only for r0's own app (not other websites, not programs)
    const trial = async (h: Record<string, string>) => { const n = reached; const s = (await fetch(at + '/credits/shielded-trial', { method: 'POST', body: '{}', headers: h })).status; return [s, reached - n]; };
    for (const h of <Record<string, string>[]>[{}, { origin: site }, { origin: site, 'sec-fetch-site': 'cross-site' }, { origin: 'null' }, { 'sec-fetch-site': 'none' }]) expect(await trial(h), JSON.stringify(h)).toEqual([403, 0]);
    for (const h of <Record<string, string>[]>[{ origin: at, 'sec-fetch-site': 'same-origin' }, { origin: at }, { 'sec-fetch-site': 'same-origin' }, { origin: 'https://localhost', 'sec-fetch-site': 'cross-site' }]) expect(await trial(h), JSON.stringify(h)).toEqual([200, 1]);
    srv.close();
  });
});

describe('malformed request targets', () => {
  it('get 400 and never stop the server', async () => {
    const srv = startHttp(async () => ({ status: 200, body: { ok: true } }), { port: 0, host: '127.0.0.1', maxBody: 1000, trustProxy: false });
    await new Promise((r) => srv.once('listening', r));
    const port = (srv.address() as any).port, bad: unknown[] = [], on = (e: unknown) => bad.push(e);
    process.on('unhandledRejection', on);
    const raw = (target: string) => new Promise<string>((ok) => { const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)); let d = ''; s.on('data', (c) => { d += c; }); s.on('close', () => ok(d.split('\r\n')[0])); s.setTimeout(1500, () => s.destroy()); });
    try {
      for (const t of ['//', '/\\', 'http://', '//:99999/']) expect(await raw(t), t).toContain('400');
      expect(await raw('/config')).toContain('200');
      await new Promise((r) => setTimeout(r, 20)); expect(bad).toEqual([]);
    } finally { process.off('unhandledRejection', on); srv.close(); }
  });
});
