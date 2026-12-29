// NIGHT-48b: a wallet read through r0's relay on a stalled connection ends after a time limit with one plain sentence
// (it said 'Checking…' for minutes, then the browser's 'Failed to fetch'); a lost connection says r0 could not be reached.
import { describe, it, expect, afterEach } from 'vitest';
import { relayJson, setRelayReadMs, RELAY_SLOW_TEXT } from '../src/lib/chainRelay.ts';
import { NO_CONNECTION_TEXT } from '../src/lib/netError.ts';
import { parseInput, lookUp, explainText } from '../src/lib/txExplain.ts';
import { gatherInsight, noChainText } from '../src/lib/walletInsight.ts';
import { generateXWingServerKey } from '../../attest/src/ohttp.ts';
import { bytesToHex, concat } from '../../attest/src/bytes.ts';

const xk = generateXWingServerKey();
const opts = (fetchImpl: typeof fetch) => ({ relayUrl: 'http://relay', gatewayKeyConfig: '', gatewayKeyConfigs: bytesToHex(concat(Uint8Array.of(xk.config.length >> 8, xk.config.length & 0xff), xk.config)), fetchImpl });

describe('relayJson', () => {
  afterEach(() => setRelayReadMs(30_000));
  it('a request that never answers ends after the limit, and the request itself is stopped', async () => {
    setRelayReadMs(200);
    let stopped = false;
    const stall = ((_u: string, init: RequestInit) => new Promise((_ok, no) => init.signal?.addEventListener('abort', () => { stopped = true; no(init.signal!.reason); }))) as unknown as typeof fetch;
    const t0 = Date.now();
    await expect(relayJson(opts(stall), '/chain/read', { chain: 'base', calls: [] })).rejects.toThrow("r0's relay did not answer within 0 seconds. Check your connection and try again.");
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(stopped).toBe(true);
    setRelayReadMs(30_000);
    expect(RELAY_SLOW_TEXT()).toBe("r0's relay did not answer within 30 seconds. Check your connection and try again.");
  });
  it('after one read ran out of time, the next reads get the shorter limit until a read is answered again', async () => {
    setRelayReadMs(400, 100);
    const stall = ((_u: string, init: RequestInit) => new Promise((_ok, no) => init.signal?.addEventListener('abort', () => no(init.signal!.reason)))) as unknown as typeof fetch;
    let t0 = Date.now();
    await expect(relayJson(opts(stall), '/chain/read', {})).rejects.toThrow(/did not answer/);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(350);
    t0 = Date.now();
    await expect(relayJson(opts(stall), '/chain/read', {})).rejects.toThrow(/did not answer/);
    expect(Date.now() - t0).toBeLessThan(350);
  });
  it('an answer whose body stalls ends too', async () => {
    setRelayReadMs(200);
    const bodyStall = ((_u: string, init: RequestInit) => Promise.resolve(new Response(new ReadableStream({ start(c) { init.signal?.addEventListener('abort', () => c.error(init.signal!.reason)); } }), { status: 200 }))) as unknown as typeof fetch;
    await expect(relayJson({ ...opts(bodyStall), pfs: false }, '/chain/read', {})).rejects.toThrow(/did not answer within/);
  });
  it("the browsers' words for a lost connection become one plain sentence", async () => {
    for (const m of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) {
      const down = (() => Promise.reject(new TypeError(m))) as unknown as typeof fetch;
      await expect(relayJson(opts(down), '/chain/read', {})).rejects.toThrow(NO_CONNECTION_TEXT);
    }
  });
});

describe('transaction check on a failed relay', () => {
  it('makes no further reads after the code read failed, and says once that the checks are missing', async () => {
    const pad = (a: string) => a.slice(2).toLowerCase().padStart(64, '0');
    // an approval of an unlisted token (decimals unknown) to a plain address: the old code read code, names and decimals
    const e = parseInput(JSON.stringify({ to: '0x' + 'ab'.repeat(20), chainId: 8453, data: '0x095ea7b3' + pad('0x' + 'bb'.repeat(20)) + '0'.repeat(62) + '64' }));
    expect(e.unsure?.length).toBe(1);
    let reads = 0, sources = 0;
    const f = await lookUp(e, async () => { reads++; throw new Error("r0's relay did not answer within 20 seconds. Check your connection and try again."); }, async () => { sources++; return []; });
    expect(reads).toBe(1);
    expect(sources).toBe(0);
    expect(f.readError).toMatch(/did not answer within 20 seconds/);
    expect(explainText(e, f)).toContain('(Chain read failed: r0\'s relay did not answer within 20 seconds. Check your connection and try again. Address checks are missing.)');
  });
});

describe('wallet report and approvals with no connection', () => {
  it('say that the connection is the problem, not r0 being busy', async () => {
    const slow = "r0's relay did not answer within 20 seconds. Check your connection and try again.";
    const x = await gatherInsight(async () => { throw new Error(slow); }, '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045');
    expect(x.chains.some((c) => c.ok)).toBe(false);
    expect(noChainText(x.chains)).toBe('No chain could be read. ' + slow);
    const busy = await gatherInsight(async () => { throw new Error("Too many lookups are going through r0's relay right now. Try again in a minute."); }, '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045');
    expect(noChainText(busy.chains)).toBe('No chain could be read right now. Try again in a minute.');
  });
});
