import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { encodeFunctionResult, parseAbi, toEventSelector, toFunctionSelector } from 'viem';
import { NET, NETS, netFrom, SEL, TOPIC, FIRST_KEY_LOG_HEAD, Reader, STATE_CHUNK, decodeLogs, decodeRecord, load, save, type Node } from '../src/chain.ts';
import { ANCHOR_CHAINS } from '../../attest/src/anchorCheck.ts';

const { anchor: ANCHOR, deployBlock: DEPLOY_BLOCK } = NET;

const root = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const log = (batch: number, leaves: number, block: number, r = root(batch + 1)) => ({ address: ANCHOR, topics: [TOPIC.anchored, root(batch), r], data: root(leaves), blockNumber: '0x' + block.toString(16), transactionHash: root(1000 + batch) });
const nodes: Node[] = [{ name: 'a', url: 'https://a.test', span: 100, group: 2 }, { name: 'b', url: 'https://b.test', span: 50, group: 3 }];
const reply = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
const quick = async () => {};

describe('addresses and selectors', () => {
  it('match the deployment and the contracts', () => {
    const dep = (f: string) => JSON.parse(fs.readFileSync(new URL(`../../../contracts/deployments/${f}.json`, import.meta.url), 'utf8'));
    const s = dep('base-sepolia'), m = dep('base');
    expect([NETS.sepolia.anchor, NETS.sepolia.registry, NETS.sepolia.deployBlock, NETS.sepolia.id]).toEqual([s.anchor, s.registry, s.blockNumber, s.chainId]);
    expect([NETS.base.anchor, NETS.base.registry, NETS.base.deployBlock, NETS.base.id]).toEqual([m.anchor, m.registry, Math.min(m.registryBlock, m.anchorBlock), m.chainId]);
    for (const n of [NETS.base, NETS.sepolia]) expect(ANCHOR_CHAINS[n.id].contract).toBe(n.anchor);
    expect(NET).toBe(NETS.base); // MAIN1: mainnet unless the address asks for the history
    expect(netFrom('?net=sepolia')).toBe(NETS.sepolia); expect(netFrom('?x=1&net=sepolia')).toBe(NETS.sepolia); expect(netFrom('?net=sepoliax')).toBe(NETS.base);
    expect(SEL).toEqual({ batches: toFunctionSelector('batches()'), count: toFunctionSelector('count()'), get: toFunctionSelector('get(uint256)'), anchoredAt: toFunctionSelector('anchoredAt(bytes32)') });
    expect(TOPIC).toEqual({ anchored: toEventSelector('RootAnchored(uint256,bytes32,uint32)'), recorded: toEventSelector('AttestationRecorded(uint256,bytes32,bytes32,string,string,uint8)') });
  });
  it('the pages may contact exactly the nodes they use, and no r0 server', () => {
    for (const f of ['../index.html', '../check/index.html']) {
      const html = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(/connect-src ([^;]+);/.exec(html)![1].split(' ').sort()).toEqual(["'self'", ...[...NETS.base.nodes, ...NETS.sepolia.nodes].map((n) => n.url)].sort());
    }
  });
});

describe('records', () => {
  const abi = parseAbi(['struct R { bytes32 measurement; bytes32 quoteHash; bytes32 composeHash; bytes mrtd; string provider; string model; uint64 verifiedAt; uint8 method; address submitter; }', 'function get(uint256) view returns (R)']);
  const data = (model: string) => encodeFunctionResult({ abi, functionName: 'get', result: { measurement: root(7) as any, quoteHash: root(8) as any, composeHash: root(9) as any, mrtd: ('0x' + 'ab'.repeat(48)) as any, provider: 'near-ai', model, verifiedAt: 1766267000n, method: 1, submitter: ANCHOR as `0x${string}` } });
  it('decodes what the contract returns', () => {
    expect(decodeRecord(3, data('Qwen/Qwen3-VL-30B-A3B-Instruct'))).toEqual({ id: 3, measurement: root(7).slice(2), mrtd: 'ab'.repeat(48), provider: 'near-ai', model: 'Qwen/Qwen3-VL-30B-A3B-Instruct', time: 1766267000, method: 1 });
  });
  it('refuses cut or altered data instead of showing half of it', () => {
    const d = data('m');
    for (const bad of [undefined, '0x', d.slice(0, 200), d.slice(0, -64), '0x' + 'ff'.repeat(400)]) expect(() => decodeRecord(0, bad)).toThrow();
    expect(decodeRecord(0, data('a\u202eb\n')).model).not.toMatch(/[^\x20-\x7e]/);
  });
});

describe('events', () => {
  it('key log heads are not receipts', () => {
    const sl = (b: number, l: number, k: number, r?: string) => ({ ...log(b, l, k, r), address: NETS.sepolia.anchor });
    const { batches } = decodeLogs([sl(0, 3, 10), sl(1, 0, 11), sl(2, 181, 12, FIRST_KEY_LOG_HEAD)], 1, 20, NETS.sepolia);
    expect(batches.map((b) => [b.batch, b.receipts, b.keyLog])).toEqual([[0, 3, false], [1, 0, true], [2, 0, true]]);
    // On Base mainnet every key log head has 0 leaves; the old Sepolia exception does not apply.
    expect(decodeLogs([log(0, 0, 10), log(1, 5, 11, FIRST_KEY_LOG_HEAD)], 1, 20).batches.map((b) => b.keyLog)).toEqual([true, false]);
    // A Sepolia event is not a mainnet batch.
    expect(decodeLogs([sl(0, 3, 10)], 1, 20, NETS.base).batches).toEqual([]);
  });
  it('ignores other contracts and removed events, refuses blocks outside the question', () => {
    expect(decodeLogs([{ ...log(0, 3, 10), address: '0x' + '22'.repeat(20) }, { ...log(1, 3, 10), removed: true }], 1, 20).batches).toEqual([]);
    expect(() => decodeLogs([log(0, 3, 21)], 1, 20)).toThrow();
  });
  it('covers every block exactly once, newest first, with a node that fails half way', async () => {
    const asked: [number, number][] = []; let calls = 0;
    const f = async (url: any, o: any) => {
      const body = JSON.parse(o.body);
      if (String(url).includes('a.test') && ++calls === 2) return reply({ error: 'busy' }, 429);
      body.forEach((c: any) => asked.push([Number(c.params[0].fromBlock), Number(c.params[0].toBlock)]));
      return reply(body.map((c: any) => ({ id: c.id, result: [] })).reverse()); // answers may come in any order
    };
    await new Reader(NET, f as any, nodes, quick).events(1, 777, () => {});
    let next = 777;
    for (const [lo, hi] of asked) { expect(hi).toBe(next); next = lo - 1; }
    expect(next).toBe(0);
  });
  it('an error for one part is never taken for "no events"', async () => {
    const f = async (_: any, o: any) => reply(JSON.parse(o.body).map((c: any, i: number) => (i ? { id: c.id, error: { message: 'pruned history unavailable' } } : { id: c.id, result: [] })));
    await expect(new Reader(NET, f as any, nodes, quick).events(1, 500, () => {})).rejects.toThrow(/pruned/);
  });
  it('never sends a base.org node more than its calls per second, also from two reads at once', async () => {
    let t = 0; const sent: [number, number][] = [];
    const clock = () => t, sleep = async (ms: number) => { t += ms; };
    const node = NETS.base.nodes[0];
    expect(node.perSec).toBe(20); expect(NETS.sepolia.nodes[0].perSec).toBe(20); expect(STATE_CHUNK).toBeLessThanOrEqual(20);
    const f = async (_: any, o: any) => {
      const body = JSON.parse(o.body); sent.push([t, body.length]);
      return reply(body.map((c: any) => ({ id: c.id, result: '0x' + '0'.repeat(63) + '5' })));
    };
    const r = new Reader(NETS.base, f as any, [node], sleep, clock);
    const roots = Array.from({ length: 47 }, (_, i) => root(i + 1));
    const [a, b] = await Promise.all([r.anchoredAt(roots), r.anchoredAt(roots)]);
    expect(a).toHaveLength(47); expect(b).toEqual(a);
    expect(Math.max(...sent.map(([, n]) => n))).toBeLessThanOrEqual(20);
    for (const [t0] of sent) expect(sent.filter(([x]) => x >= t0 && x < t0 + 1000).reduce((s, [, n]) => s + n, 0)).toBeLessThanOrEqual(20);
    expect(sent.reduce((s, [, n]) => s + n, 0)).toBe(94);
  });
  it('sends a read to the next node instead of waiting for a busy one', async () => {
    let t = 0; const sent: [string, number, number][] = [];
    const f = async (url: any, o: any) => {
      const body = JSON.parse(o.body); sent.push([new URL(String(url)).host, t, body.length]);
      return reply(body.map((c: any) => ({ id: c.id, result: '0x' + '0'.repeat(63) + '5' })));
    };
    const r = new Reader(NETS.base, f as any, NETS.base.nodes, async (ms) => { t += ms; }, () => t);
    expect(await r.anchoredAt(Array.from({ length: 47 }, (_, i) => root(i + 1)))).toHaveLength(47);
    expect(sent.map(([h, , n]) => `${h} ${n}`)).toEqual(['mainnet.base.org 20', 'base-rpc.publicnode.com 20', 'base-rpc.publicnode.com 7']);
    expect(t).toBe(0); // nobody waited
  });
});

describe('what the device keeps', () => {
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
  const batch = (n: number, block: number, time = 5) => ({ batch: n, root: root(n + 1), receipts: 2, keyLog: false, block, tx: root(n + 50), time });
  it('keeps settled batches only, and nothing that is not confirmed', () => {
    const s = store(), head = DEPLOY_BLOCK + 10_000;
    save(s, head, [batch(0, DEPLOY_BLOCK + 5), batch(1, head - 3)], [{ id: 0, tx: root(9) }]);
    expect(load(s)).toMatchObject({ upTo: head - 1500, batches: [{ batch: 0 }], records: [{ id: 0 }] });
    const t = store(); save(t, head, [batch(0, DEPLOY_BLOCK + 5, 0)], []);
    expect(load(t)).toBeUndefined();
  });
  it('a damaged copy is read again from the chain', () => {
    const s = store();
    for (const bad of ['', '{', 'null', '{"upTo":1}', JSON.stringify({ upTo: DEPLOY_BLOCK + 9, batches: [{ batch: 1, root: 'x' }], records: [] })]) { s.m.set('r0-proof-8453-v1', bad); expect(load(s)).toBeUndefined(); }
  });
  it('each chain keeps its own copy', () => {
    const s = store(), head = NETS.sepolia.deployBlock + 10_000;
    save(s, head, [batch(0, NETS.sepolia.deployBlock + 5)], [], NETS.sepolia);
    expect([...s.m.keys()]).toEqual(['r0-proof-v1']);
    expect(load(s, NETS.sepolia)).toMatchObject({ batches: [{ batch: 0 }] });
    expect(load(s, NETS.base)).toBeUndefined();
  });
});

describe('many roots in one call (ANCHOR-1min 9)', () => {
  it('Multicall3 encoding matches the ABI, and its answer is read back exactly', async () => {
    const { encodeFunctionData, encodeFunctionResult, parseAbi } = await import('viem');
    const { encodeAggregate3, decodeAggregate3, MULTICALL3 } = await import('../src/chain.ts');
    const abi = parseAbi(['function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)']);
    const to = NETS.base.anchor, datas = [1, 2, 3].map((i) => SEL.anchoredAt + root(i).slice(2));
    expect(encodeAggregate3(to, datas)).toBe(encodeFunctionData({ abi, functionName: 'aggregate3', args: [datas.map((d) => ({ target: to as any, allowFailure: false, callData: d as any }))] }));
    const ret = encodeFunctionResult({ abi, functionName: 'aggregate3', result: [5, 0, 7].map((t) => ({ success: true, returnData: ('0x' + t.toString(16).padStart(64, '0')) as any })) });
    expect(decodeAggregate3(ret, 3).map((x) => Number(BigInt(x)))).toEqual([5, 0, 7]);
    expect(() => decodeAggregate3(ret, 2)).toThrow();
    const failed = encodeFunctionResult({ abi, functionName: 'aggregate3', result: [{ success: false, returnData: '0x' }] });
    expect(() => decodeAggregate3(failed, 1)).toThrow();
    expect(MULTICALL3).toBe('0xca11bde05977b3631167028862be2a173976ca11');
  });
  it('a thousand roots take a handful of calls; a node without the multicall falls back to one call per root', async () => {
    const { encodeFunctionResult, parseAbi } = await import('viem');
    const abi = parseAbi(['function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)']);
    let t = 0, calls = 0, multi = 0, refuse = false;
    const f = async (_: any, o: any) => {
      const body = JSON.parse(o.body); calls += body.length;
      return reply(body.map((c: any) => {
        const data: string = c.params[0].data;
        if (data.startsWith('0x82ad56cb')) { multi++; if (refuse) return { id: c.id, error: { message: 'execution reverted' } }; const n = Number(BigInt('0x' + data.slice(74, 138))); return { id: c.id, result: encodeFunctionResult({ abi, functionName: 'aggregate3', result: Array.from({ length: n }, () => ({ success: true, returnData: ('0x' + '0'.repeat(63) + '9') as any })) }) }; }
        return { id: c.id, result: '0x' + '0'.repeat(63) + '9' };
      }));
    };
    const r = new Reader(NETS.base, f as any, NETS.base.nodes, async (ms) => { t += ms; }, () => t);
    const roots = Array.from({ length: 1000 }, (_, i) => root(i + 1));
    expect(await r.anchoredAt(roots)).toEqual(roots.map(() => 9));
    expect(calls).toBe(4);
    refuse = true; calls = 0;
    expect(await r.anchoredAt(roots.slice(0, 100))).toEqual(roots.slice(0, 100).map(() => 9));
    expect(calls).toBeGreaterThanOrEqual(100);
  });
});
