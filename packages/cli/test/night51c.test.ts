// NIGHT-51c: a program stopped (Ctrl+Z) or blocked past the stall limit keeps the answer that arrived meanwhile.
import { describe, it, expect } from 'vitest';
import { Worker } from 'node:worker_threads';
import { stallFetch, StalledError, CONFIRM_MS } from '../src/stallFetch.ts';

/** A server in its own thread (it keeps sending while this thread is stopped): 'one', then 'two' 30 ms later, then the end. */
async function server(): Promise<{ url: string; stop: () => Promise<number> }> {
  const w = new Worker(`
    const http = require('node:http'); const { parentPort } = require('node:worker_threads');
    const s = http.createServer((q, r) => { r.writeHead(200); r.write('one'); setTimeout(() => r.write('two'), 30); setTimeout(() => r.end(), 60); });
    s.listen(0, '127.0.0.1', () => parentPort.postMessage(s.address().port));`, { eval: true });
  const port = await new Promise<number>((ok) => w.once('message', ok));
  return { url: `http://127.0.0.1:${port}/`, stop: () => w.terminate() };
}
const block = (ms: number) => { const end = Date.now() + ms; while (Date.now() < end) { /* this thread does nothing, as when stopped */ } };

describe('NIGHT-51c stallFetch after a stop', () => {
  it('reads what came while the program was stopped longer than the limit', async () => {
    const s = await server();
    try {
      const r = await stallFetch(fetch, 150)(s.url);
      const rd = r.body!.getReader(), dec = new TextDecoder();
      let got = dec.decode((await rd.read()).value);
      const next = rd.read(); // the clock runs from here
      await new Promise((ok) => setImmediate(ok)); // the read has started (its clock is set); 'two' is 30 ms away
      block(500);
      for (let x = await next; !x.done; x = await rd.read()) got += dec.decode(x.value);
      expect(got).toBe('onetwo');
    } finally { await s.stop(); }
  });
  it('a connection that still sends nothing ends one confirm wait after the limit', async () => {
    expect(CONFIRM_MS).toBe(1_000);
    const f = (async (_i: any, init: RequestInit = {}) => new Promise<never>((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)))) as typeof fetch;
    const t0 = Date.now();
    const e = await stallFetch(f, 100)('http://x/').catch((x) => x);
    expect(e).toBeInstanceOf(StalledError);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100 + CONFIRM_MS - 20);
  });
});
