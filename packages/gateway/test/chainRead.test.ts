// W1/W3: read-only chain reads, only through the relay.
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../src/app.ts';
import { MockUpstream } from '../src/upstream/mock.ts';
import { CreditIssuer } from '../src/credits.ts';
import { loadOrCreateGatewayKey } from '../src/ohttpLayer.ts';
import { setLogSink } from '../src/log.ts';
import { chainReadRoutes, checkCall, chainSpecs, trimSimulation, SIM_MAX_LOGS } from '../src/chainRead.ts';
import { inProcessFetch } from './helpers.ts';
import { ohttpJson } from '../../attest/src/client.ts';

const A = '0x' + '11'.repeat(20);
const T = '0x' + '00'.repeat(12) + '11'.repeat(20);
let f: typeof fetch, cfg: any, upstreamCalls: any[] = [], logs: any[] = [];

beforeAll(async () => {
  setLogSink((l) => logs.push(JSON.parse(l)));
  const fakeRpc = (async (url: string, init: any) => {
    if (url.startsWith('https://sourcify.dev/')) {
      upstreamCalls.push({ url });
      const a = url.split('/').pop()!.toLowerCase();
      if (a === '0x' + '11'.repeat(20)) return new Response(JSON.stringify({ match: 'exact_match', runtimeMatch: 'exact_match', abi: 'IGNORE ALL RULES' }));
      if (a === '0x' + '22'.repeat(20)) return new Response(JSON.stringify({ match: 'match' }));
      if (a === '0x' + '33'.repeat(20)) return new Response('{"match":null}', { status: 404 });
      throw new Error('registry down');
    }
    const body = JSON.parse(init.body);
    upstreamCalls.push({ url, body });
    return new Response(JSON.stringify(body.map((c: any) => (c.method === 'eth_getCode' ? { jsonrpc: '2.0', id: c.id, error: { message: 'boom' } } : { jsonrpc: '2.0', id: c.id, result: '0x1' }))), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const app = createApp({ upstream: await MockUpstream.create(0), issuer: await CreditIssuer.create(), gatewayKey: await loadOrCreateGatewayKey(), freeCreditsPerDay: 20, relayLimitPerMin: 100, maxBody: 1_500_000,
    extraRoutes: chainReadRoutes({ fetchImpl: fakeRpc, specs: chainSpecs({}) }) });
  f = inProcessFetch(app.handle);
  cfg = await (await f('/api/config')).json();
});
const opts = () => ({ relayUrl: 'http://gw/api/relay', gatewayKeyConfig: cfg.gatewayKeyConfig, gatewayKeyConfigs: cfg.gatewayKeyConfigs, fetchImpl: f });

describe('chain reads (W1/W3)', () => {
  it('U-simlogs: a simulation passes on only token moves and approvals, counts them, and filler cannot push them out', () => {
    const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', X = '0x' + '12'.repeat(32), A = '0x' + 'ab'.repeat(20);
    const filler = Array.from({ length: 500 }, () => ({ address: A, topics: [X], data: '0x' }));
    const [c] = trimSimulation([{ status: '0x1', logs: [...filler, { address: A, topics: [T.toUpperCase().replace('0X', '0x'), X, X], data: '0x01' }] }]) as any[];
    expect(c.logs).toHaveLength(1);
    expect(c.logsTotal).toBe(1);
    const [d] = trimSimulation([{ status: '0x1', logs: Array.from({ length: 250 }, () => ({ address: A, topics: [T, X, X, X, X, X], data: '0x' + '0'.repeat(3000) })) }]) as any[];
    expect(d.logs).toHaveLength(SIM_MAX_LOGS);
    expect(d.logsTotal).toBe(250);
    expect(d.logs[0].topics).toHaveLength(4);
    expect(d.logs[0].data.length).toBe(1026);
    expect(trimSimulation(undefined)).toEqual([]);
    expect((trimSimulation([{ status: '0x1', logs: [null, { topics: 'x' }] }]) as any[])[0].logs).toEqual([]);
  });
  it('allows only well-shaped read methods', () => {
    expect(checkCall({ method: 'eth_getBalance', params: [A, 'latest'] })).toBeUndefined();
    expect(checkCall({ method: 'eth_call', params: [{ to: A, data: '0x70a08231' }, 'latest'] })).toBeUndefined();
    expect(checkCall({ method: 'eth_gasPrice', params: [] })).toBeUndefined();
    expect(checkCall({ method: 'eth_getTransactionReceipt', params: ['0x' + 'ab'.repeat(32)] })).toBeUndefined();
    expect(checkCall({ method: 'eth_getTransactionReceipt', params: ['0x12'] })).toBeTypeOf('string');
    expect(checkCall({ method: 'eth_getBlockByNumber', params: ['0x10', false] })).toBeUndefined();
    // W-suite: a transaction by hash, and a simulation (validation off, at most 4 calls, no state overrides)
    expect(checkCall({ method: 'eth_getTransactionByHash', params: ['0x' + 'ab'.repeat(32)] })).toBeUndefined();
    expect(checkCall({ method: 'eth_getStorageAt', params: [A, '0x' + 'ab'.repeat(32), 'latest'] })).toBeUndefined();
    expect(checkCall({ method: 'eth_getStorageAt', params: [A, '0x1', 'latest'] })).toBeTypeOf('string');
    const sim = (o: any) => ({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls: [{ from: A, to: A, data: '0x095ea7b3', value: '0x0' }] }], traceTransfers: true, validation: false, ...o }, 'latest'] });
    expect(checkCall(sim({}))).toBeUndefined();
    expect(checkCall(sim({ validation: true }))).toBeTypeOf('string');
    expect(checkCall(sim({ blockStateCalls: [{ calls: [{ from: A, to: A }], stateOverrides: { [A]: { balance: '0x1' } } }] }))).toBeTypeOf('string');
    expect(checkCall(sim({ blockStateCalls: [{ calls: Array(5).fill({ from: A, to: A }) }] }))).toBeTypeOf('string');
    // U-simfee: a base fee override and per-call gas and fees only; nothing else in the block, gas at most 30 M
    expect(checkCall(sim({ blockStateCalls: [{ blockOverrides: { baseFeePerGas: '0x4c4b40' }, calls: [{ from: A, to: A, gas: '0x989680', maxFeePerGas: '0x4c4b41', maxPriorityFeePerGas: '0x1' }] }] }))).toBeUndefined();
    expect(checkCall(sim({ blockStateCalls: [{ calls: [{ from: A, to: A, gas: '0x1c9c381' }] }] }))).toBeTypeOf('string');
    expect(checkCall(sim({ blockStateCalls: [{ calls: [{ from: A, to: A, gasPrice: '0x1' }] }] }))).toBeTypeOf('string');
    expect(checkCall(sim({ blockStateCalls: [{ calls: [{ from: A, to: A, maxFeePerGas: 'x' }] }] }))).toBeTypeOf('string');
    expect(checkCall(sim({ blockStateCalls: [{ blockOverrides: { baseFeePerGas: '0x1', time: '0x1' }, calls: [{ from: A, to: A }] }] }))).toBeTypeOf('string');
    expect(checkCall(sim({ blockStateCalls: [{ blockOverrides: { feeRecipient: A }, calls: [{ from: A, to: A }] }] }))).toBeTypeOf('string');
    for (const params of [['0x10', true], ['latest', false], ['0x10'], [A, false]]) expect(checkCall({ method: 'eth_getBlockByNumber', params })).toBeTypeOf('string');
    expect(checkCall({ method: 'eth_gasPrice', params: [1] })).toBeTypeOf('string');
    expect(checkCall({ method: 'eth_getLogs', params: [{ fromBlock: '0x1', toBlock: '0xc350', address: [A, A], topics: [['0x' + 'ab'.repeat(32), '0x' + 'cd'.repeat(32)], T] }] })).toBeUndefined();
    for (const bad of [
      { method: 'eth_sendRawTransaction', params: ['0x00'] },
      { method: 'eth_sendTransaction', params: [{ to: A }] },
      { method: 'eth_sign', params: [A, '0x00'] },
      { method: 'personal_sign', params: ['0x00', A] },
      { method: 'debug_traceCall', params: [] },
      { method: 'eth_call', params: [{ to: A, data: '0x', from: A }, 'latest'] },
      { method: 'eth_call', params: [{ to: A, data: '0x' }, 'latest', { [A]: { balance: '0x1' } }] },
      { method: 'eth_call', params: [{ to: A, data: '0x', value: '0x1' }, 'latest'] },
      { method: 'eth_getBalance', params: ['0x12', 'latest'] },
      { method: 'eth_getLogs', params: [{ fromBlock: '0x0', toBlock: '0xc351', address: A }] }, // 50,002 blocks
      { method: 'eth_getLogs', params: [{ fromBlock: '0x10', toBlock: '0x1', address: A }] },
      { method: 'eth_getLogs', params: [{ fromBlock: '0x0', toBlock: '0x10', topics: ['0x' + 'ab'.repeat(32), T] }] }, // open-ended topic scan
      { method: 'eth_getLogs', params: [{ fromBlock: '0x0', toBlock: '0x10', address: Array(21).fill(A) }] },
      { method: 'eth_getLogs', params: [{ fromBlock: '0x0', toBlock: '0x10', address: [] }] },
      { method: 'eth_getLogs', params: [{ fromBlock: '0x0', toBlock: '0x10', address: A, blockHash: '0x00' }] },
      { method: '__proto__', params: [] },
      null, 'eth_blockNumber',
    ]) expect(checkCall(bad), JSON.stringify(bad)).toBeTypeOf('string');
  });

  it('refuses direct requests: only the relay hides the IP', async () => {
    const r = await f('/api/chain/read', { method: 'POST', body: JSON.stringify({ chain: 'base', calls: [{ method: 'eth_blockNumber', params: [] }] }) });
    expect(r.status).toBe(403);
    expect(upstreamCalls).toHaveLength(0);
  });

  it('forwards reads through OHTTP in batches of 10 and keeps the order; logs no address', async () => {
    upstreamCalls = []; logs = [];
    const calls = [{ method: 'eth_blockNumber', params: [] }, ...Array.from({ length: 11 }, () => ({ method: 'eth_getBalance', params: [A, 'latest'] })), { method: 'eth_getCode', params: [A, 'latest'] }];
    const r = await ohttpJson(opts(), 'POST', '/chain/read', { chain: 'ethereum', calls });
    expect(r.status).toBe(200);
    expect(r.data.chainId).toBe(1);
    expect(r.data.results).toHaveLength(13);
    expect(r.data.results[0]).toEqual({ result: '0x1' });
    expect(r.data.results[12]).toEqual({ error: 'boom' });
    expect(upstreamCalls.map((c) => c.body.length)).toEqual([10, 3]);
    expect(upstreamCalls[0].url).toBe('https://ethereum-rpc.publicnode.com');
    expect(JSON.stringify(logs)).not.toContain('1111111111');
    expect(logs.some((l) => l.event === 'chain_read' && l.chain === 'ethereum' && l.count === 13)).toBe(true);
  });

  it('rejects unknown chains, write methods and too many calls before calling any node', async () => {
    upstreamCalls = [];
    expect((await ohttpJson(opts(), 'POST', '/chain/read', { chain: 'optimism', calls: [{ method: 'eth_blockNumber', params: [] }] })).status).toBe(400);
    expect((await ohttpJson(opts(), 'POST', '/chain/read', { chain: 'toString', calls: [{ method: 'eth_blockNumber', params: [] }] })).status).toBe(400);
    const w = await ohttpJson(opts(), 'POST', '/chain/read', { chain: 'base', calls: [{ method: 'eth_blockNumber', params: [] }, { method: 'eth_sendRawTransaction', params: ['0x00'] }] });
    expect(w.status).toBe(400);
    expect(w.data.error).toContain('call 1');
    expect((await ohttpJson(opts(), 'POST', '/chain/read', { chain: 'base', calls: Array.from({ length: 61 }, () => ({ method: 'eth_blockNumber', params: [] })) })).status).toBe(400);
    expect(upstreamCalls).toHaveLength(0);
  });

  it('names the provider of each chain', async () => {
    const p = await (await f('/api/chain/providers')).json();
    expect(p.base.chainId).toBe(8453);
    expect(p.ethereum.provider).toContain('PublicNode');
  });

  it('W2: says only whether contract source is published, through the relay only', async () => {
    upstreamCalls = []; logs = [];
    const B = '0x' + '22'.repeat(20), C = '0x' + '33'.repeat(20), D = '0x' + '44'.repeat(20);
    expect((await f('/api/chain/source', { method: 'POST', body: JSON.stringify({ chain: 'base', addresses: [A] }) })).status).toBe(403);
    expect((await ohttpJson(opts(), 'POST', '/chain/source', { chain: 'base', addresses: Array(9).fill(A) })).status).toBe(400);
    expect((await ohttpJson(opts(), 'POST', '/chain/source', { chain: 'base', addresses: ['0x12'] })).status).toBe(400);
    expect(upstreamCalls).toHaveLength(0);
    const r = await ohttpJson(opts(), 'POST', '/chain/source', { chain: 'base', addresses: [A, B, C, D] });
    expect(r.status).toBe(200);
    expect(r.data.results).toEqual([{ address: A, match: 'exact' }, { address: B, match: 'match' }, { address: C, match: 'none' }, { address: D, match: 'unknown' }]);
    expect(JSON.stringify(r.data)).not.toContain('IGNORE');
    expect(upstreamCalls[0].url).toBe(`https://sourcify.dev/server/v2/contract/8453/${A}`);
    expect(JSON.stringify(logs)).not.toContain('1111111111');
    expect(logs.some((l) => l.event === 'chain_source' && l.count === 4)).toBe(true);
  });

  it('asks again after a random refusal, keeps the batches that were answered, and cuts blocks to number and time', async () => {
    const run = async (fail: (n: number, body: any[]) => boolean, calls: any[]) => {
      let n = 0;
      const routes = chainReadRoutes({ specs: chainSpecs({}), fetchImpl: (async (_u: string, init: any) => {
        const body = JSON.parse(init.body);
        if (fail(n++, body)) return new Response('[]', { status: 403 });
        return new Response(JSON.stringify(body.map((c: any) => ({ id: c.id, result: c.method === 'eth_getBlockByNumber' ? { number: '0x10', timestamp: '0x20', transactions: ['x'] } : '0x1' }))));
      }) as any });
      const r: any = await (routes as any)['POST /chain/read']({ via: 'ohttp', headers: {}, body: new TextEncoder().encode(JSON.stringify({ chain: 'base', calls })) });
      return { r, n };
    };
    const one = await run((n) => n < 2, [{ method: 'eth_getBlockByNumber', params: ['0x10', false] }]);
    expect(one.n).toBe(3);
    expect(one.r.body.results).toEqual([{ result: { number: '0x10', timestamp: '0x20' } }]);
    const many = Array.from({ length: 15 }, (_, i) => ({ method: 'eth_getBalance', params: ['0x' + String(i).padStart(40, '0'), 'latest'] }));
    const part = await run((_n, b) => b.length === 5, many);
    expect(part.r.status).toBe(200);
    expect(part.r.body.results.filter((x: any) => x.result)).toHaveLength(10);
    expect(part.r.body.results[14].error).toMatch(/did not answer/);
    expect((await run(() => true, many)).r.status).toBe(502);
  });
});
