// U-stopend: when the reader stops an answer, the provider is told, so it does not write on for nobody.
import http from 'node:http';
import { describe, it, expect } from 'vitest';
import { startHttp } from '../src/http.ts';
import { reframe, paced } from '../src/reframe.ts';
import { NearUpstream } from '../src/upstream/near.ts';
import { ChutesUpstream } from '../src/upstream/chutes.ts';

const listening = (s: http.Server) => new Promise<number>((ok) => { const go = () => ok((s.address() as any).port); if (s.listening) go(); else s.once('listening', go); });
const until = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20)); return f(); };
/** A provider that writes an event every 20 ms, for ever. */
async function provider() {
  const st = { open: 0, left: 0 };
  const srv = http.createServer((q, s) => {
    q.resume(); st.open++;
    s.writeHead(200, { 'content-type': 'text/event-stream' });
    const t = setInterval(() => s.write('data: {"x":1}\n\n'), 20);
    s.on('close', () => { clearInterval(t); st.left++; });
  });
  srv.listen(0, '127.0.0.1');
  return { st, srv, url: `http://127.0.0.1:${await listening(srv)}` };
}

describe('Stop reaches the provider', () => {
  for (const [name, make] of [
    ['near', (url: string) => { const u: any = Object.create(NearUpstream.prototype); u.base = url; u.apiKey = 'k'; u.fetchImpl = fetch; return (u as NearUpstream).chat('m', {}, new Uint8Array([1])); }],
    ['chutes', (url: string) => { const u: any = Object.create(ChutesUpstream.prototype); const id = '11111111-1111-1111-1111-111111111111'; u.chute = new Map([['m', id]]); u.apiKey = 'k'; u.token = async () => 't'; u.fetchImpl = (_: string, i: any) => fetch(url, i); return (u as ChutesUpstream).chat('m', { 'x-r0-chutes-instance': id }, new Uint8Array([1])); }],
  ] as const) for (const [how, wrap] of [['plain', (s: AsyncIterable<Uint8Array>) => s], ['padded', (s: AsyncIterable<Uint8Array>) => reframe(s, { sse: true })], ['paced', (s: AsyncIterable<Uint8Array>) => paced(s)]] as const) {
    it(`${name}, ${how}`, async () => {
      const p = await provider();
      const gw = startHttp(async () => { const up = await make(p.url); return { status: 200, stream: wrap(up.stream) } as any; }, { port: 0, host: '127.0.0.1', maxBody: 1000, trustProxy: false });
      try {
        const ac = new AbortController();
        const r = await fetch(`http://127.0.0.1:${await listening(gw)}/gateway`, { method: 'POST', body: 'x', signal: ac.signal });
        await r.body!.getReader().read();
        expect(p.st).toEqual({ open: 1, left: 0 });
        ac.abort();
        expect(await until(() => p.st.left === 1)).toBe(true);
      } finally { gw.close(); p.srv.closeAllConnections(); p.srv.close(); }
    });
  }
});
