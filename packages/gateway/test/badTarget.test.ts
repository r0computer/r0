// A malformed request address must never stop a server (found 2026-12-21: "GET //" ended the process).
import net from 'node:net';
import fs from 'node:fs';
import { it, expect } from 'vitest';
import { serve } from '../../cli/src/agent.ts';
const raw = (port: number, text: string, cut = false) => new Promise<string>((ok) => { const s = net.connect(port, '127.0.0.1', () => { s.write(text); if (cut) setTimeout(() => s.destroy(), 30); }); let d = ''; s.on('data', (c) => { d += c; }); s.on('close', () => ok(d.split('\r\n')[0])); s.on('error', () => {}); s.setTimeout(1500, () => s.destroy()); });
it('r0 serve survives malformed addresses and broken uploads', async () => {
  const bad: unknown[] = [], on = (e: unknown) => bad.push(e); process.on('unhandledRejection', on);
  const srv = await serve({ port: 0, api: 'http://127.0.0.1:9', fetchImpl: (async () => { throw new Error('off'); }) as any }); const port = (srv.address() as any).port;
  try {
    await raw(port, 'GET :99999/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    await raw(port, 'POST /v1/chat/completions HTTP/1.1\r\nHost: x\r\nContent-Length: 500\r\n\r\n{"a"', true);
    expect(await raw(port, 'GET /nothing HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')).toContain('404');
    await new Promise((r) => setTimeout(r, 50)); expect(bad).toEqual([]);
  } finally { process.off('unhandledRejection', on); srv.close(); }
});
it('every server that parses a request address does it inside a try', () => {
  for (const f of ['gateway/src/http.ts', 'relay/src/relay.ts', 'enclave/src/server.ts']) {
    const lines = fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8').split('\n').filter((l) => l.includes('new URL(req.url'));
    expect(lines.length, f).toBe(1); expect(lines[0], f).toMatch(/try \{ url = new URL.*catch/);
  }
});
