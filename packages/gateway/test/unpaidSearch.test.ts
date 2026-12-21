import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { trailerPost, searchCalls, DailyCount } from '../src/upstream/trailerPost.ts';
import { TinfoilUpstream } from '../src/upstream/tinfoil.ts';
import { setLogSink } from '../src/log.ts';

// A router stand-in: streams three parts and reports the use in a trailer, like the real one.
let srv: http.Server, base = '', usage = '', got: http.IncomingHttpHeaders = {}, sent = 0;
beforeAll(async () => {
  srv = http.createServer((q, r) => {
    got = q.headers; sent = 0; q.resume();
    r.writeHead(200, { 'content-type': 'text/event-stream', 'ehbp-response-nonce': 'ab'.repeat(32), trailer: 'X-Tinfoil-Usage-Metrics' });
    const step = () => { if (sent < 3) { r.write(`part${++sent}`); setTimeout(step, 15); } else { r.addTrailers({ 'X-Tinfoil-Usage-Metrics': usage }); r.end(); } };
    step();
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => { srv.close(); });

const H = { 'x-r0-enclave-host': 'router-0.tinfoil.sh', 'ehbp-encapsulated-key': 'ab' };
const make = (max: number) => {
  const t = new TinfoilUpstream('KEY', (async () => { throw new Error('no network'); }) as any, undefined, undefined, undefined, (_u, h, b) => trailerPost(base, h, b), new DailyCount(max));
  (t as any).available = [{ id: 'tinfoil/gpt-oss-120b' }];
  return t;
};
const read = async (s: AsyncIterable<Uint8Array>) => { let o = ''; for await (const c of s) o += new TextDecoder().decode(c); return o; };

describe('U-bind: searches nobody paid for', () => {
  it('reads the count from the usage line only', () => {
    expect(searchCalls('prompt=1,completion=2,total=3,model=gpt-oss-120b,web_search_calls=2,cost_usd=0.052')).toBe(2);
    expect(searchCalls('prompt=1,completion=2,total=3,model=x,cost_usd=0.00005')).toBe(0);
    expect(searchCalls('model=xweb_search_calls=9')).toBe(0);
    expect(searchCalls(undefined)).toBe(0);
  });
  it('an ordinary answer passes unchanged and is not counted', async () => {
    usage = 'prompt=1,completion=2,total=3,model=gpt-oss-120b,cost_usd=0.00005';
    const t = make(1), r = await t.chat('tinfoil/gpt-oss-120b', H, new Uint8Array(8));
    expect(r.headers?.['ehbp-response-nonce']).toBe('ab'.repeat(32));
    expect(await read(r.stream)).toBe('part1part2part3');
    expect(got['x-tinfoil-model']).toBe('gpt-oss-120b');
    expect(got['x-tinfoil-request-usage-metrics']).toBe('true');
    expect(t.models()).toHaveLength(1);
  });
  it('a search counts, also when the reader leaves early, and the ceiling withdraws the models', async () => {
    const logs: string[] = []; setLogSink((l) => logs.push(l));
    usage = 'prompt=1,completion=2,total=3,model=gpt-oss-120b,web_search_calls=1,cost_usd=0.05';
    const t = make(2);
    await read((await t.chat('tinfoil/gpt-oss-120b', H, new Uint8Array(8))).stream);
    expect(t.models()).toHaveLength(1);
    for await (const _ of (await t.chat('tinfoil/gpt-oss-120b', H, new Uint8Array(8))).stream) break; // Stop
    await expect.poll(() => t.models().length, { timeout: 2000 }).toBe(0);
    expect(logs.filter((l) => l.includes('search_unpaid'))).toHaveLength(2);
  });
  it('the count starts again the next UTC day', () => {
    let d = new Date('2026-12-21T23:59:00Z');
    const u = new DailyCount(1, () => d);
    u.add(); expect(u.over).toBe(true);
    d = new Date('2026-12-22T00:00:01Z'); expect(u.over).toBe(false);
  });
});
