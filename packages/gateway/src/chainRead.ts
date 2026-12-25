// W1/W3: read-only chain reads for the app, only through the Oblivious HTTP relay. The relay sees the user's IP but
// not the request; r0's gateway sees the request but not the IP; the RPC provider sees r0's server, never the user.
// Only a short list of read methods with strictly shaped parameters is forwarded: nothing here can sign, send or
// change state, and no address or call data is logged (only the chain and how many calls).
import type { Req, Res } from './types.ts';
import { json } from './types.ts';
import { Gate } from './ratelimit.ts';
import { log } from './log.ts';

export interface ChainSpec { id: number; name: string; rpc: string; provider: string }
/** Public RPC endpoints (no account, no key). Overridable with R0_RPC_BASE, R0_RPC_ETHEREUM, R0_RPC_BASE_SEPOLIA. */
export function chainSpecs(env: Record<string, string | undefined> = process.env): Record<string, ChainSpec> {
  return {
    base: { id: 8453, name: 'Base', rpc: env.R0_RPC_BASE ?? 'https://base-rpc.publicnode.com', provider: env.R0_RPC_BASE ? 'custom' : 'PublicNode (base-rpc.publicnode.com)' },
    ethereum: { id: 1, name: 'Ethereum', rpc: env.R0_RPC_ETHEREUM ?? 'https://ethereum-rpc.publicnode.com', provider: env.R0_RPC_ETHEREUM ? 'custom' : 'PublicNode (ethereum-rpc.publicnode.com)' },
    'base-sepolia': { id: 84532, name: 'Base Sepolia', rpc: env.R0_RPC_BASE_SEPOLIA ?? 'https://sepolia.base.org', provider: env.R0_RPC_BASE_SEPOLIA ? 'custom' : 'Base public RPC (sepolia.base.org)' },
  };
}

export const MAX_CALLS = 60;
/** Largest block range of one log search (PublicNode's limit on Base; on Ethereum it serves only recent blocks). */
export const MAX_LOG_SPAN = 50_000;
const BATCH = 10;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const QTY = /^0x(0|[1-9a-fA-F][0-9a-fA-F]{0,15})$/;
const DATA = /^0x([0-9a-fA-F]{2}){0,4096}$/;
const MAX_SIM_GAS = 30_000_000n;
const TOPIC = /^0x[0-9a-fA-F]{64}$/;
const isTag = (t: unknown) => t === 'latest' || (typeof t === 'string' && QTY.test(t));

export interface Call { method: string; params: unknown[] }

/** The events the app reads from a simulation: ERC-20/721 Transfer and Approval, ApprovalForAll, and ERC-1155
 *  TransferSingle/TransferBatch (ETH moves come as Transfer events of 0xeeee...eeee with traceTransfers on). */
export const SIM_TOPICS = new Set([
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', // Transfer
  '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925', // Approval
  '0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31', // ApprovalForAll
  '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62', // TransferSingle
  '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb', // TransferBatch
]);
export const SIM_MAX_LOGS = 200;
/** U-simlogs: only the events above are passed on, in order, at most SIM_MAX_LOGS per call, with `logsTotal` (how many
 *  of them there were). Before, the first 64 events of any kind were passed on, so a contract could emit 64 filler
 *  events before the transfer that empties the account and the check showed nothing moving. */
export function trimSimulation(calls: unknown): unknown[] {
  return (Array.isArray(calls) ? calls : []).map((c: any) => {
    const moves = (Array.isArray(c?.logs) ? c.logs : []).filter((l: any) => l && Array.isArray(l.topics) && SIM_TOPICS.has(String(l.topics[0]).toLowerCase()));
    return { status: c?.status, returnData: String(c?.returnData ?? '0x').slice(0, 2050), error: c?.error ? String(c.error.message ?? c.error).slice(0, 200) : undefined,
      logsTotal: moves.length, logs: moves.slice(0, SIM_MAX_LOGS).map((l: any) => ({ address: l.address, topics: l.topics.slice(0, 4), data: String(l.data ?? '0x').slice(0, 1026) })) };
  });
}

/** Returns an error sentence, or undefined when the call is an allowed read with well-shaped parameters. */
export function checkCall(c: unknown): string | undefined {
  if (!c || typeof c !== 'object') return 'call must be an object';
  const { method, params } = c as Call;
  if (!Array.isArray(params)) return 'params must be an array';
  const keys = (o: unknown, allowed: string[]) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => allowed.includes(k));
  switch (method) {
    case 'eth_blockNumber': case 'eth_chainId': case 'eth_gasPrice':
      return params.length === 0 ? undefined : 'no params expected';
    case 'eth_getBlockByNumber': // when a block was made (the answer is cut to number and time, see rpcBatch)
      return params.length === 2 && QTY.test(String(params[0])) && params[1] === false ? undefined : 'expected [block number, false]';
    case 'eth_getTransactionReceipt': // W7: follow a transaction the user sent from their own wallet
      return params.length === 1 && TOPIC.test(String(params[0])) ? undefined : 'expected [transaction hash]';
    case 'eth_getTransactionByHash': // W-suite A1: explain a transaction the user names by its hash
      return params.length === 1 && TOPIC.test(String(params[0])) ? undefined : 'expected [transaction hash]';
    case 'eth_simulateV1': {
      // W-suite A1/A2: run up to 4 calls on a copy of the latest state and report token and ETH moves. Nothing is
      // sent or signed; validation stays off (no signatures exist) and state overrides are not allowed.
      // U-simfee: the only override is the block's base fee, and each call may carry a gas limit (at most 30 M) and
      // EIP-1559 fees, so the simulated block does not show the base fee and gas price of 0 a contract could look for.
      const [o, tag] = params as [any, unknown];
      if (params.length !== 2 || !isTag(tag) || !keys(o, ['blockStateCalls', 'traceTransfers', 'validation']) || o.traceTransfers !== true || o.validation !== false) return 'expected [{blockStateCalls, traceTransfers: true, validation: false}, block]';
      const b = o.blockStateCalls;
      if (!Array.isArray(b) || b.length !== 1 || !keys(b[0], ['calls', 'blockOverrides'])) return 'one block with calls only';
      const bo = b[0].blockOverrides;
      if (bo !== undefined && (!keys(bo, ['baseFeePerGas']) || !QTY.test(String(bo.baseFeePerGas)))) return 'only the base fee may be set';
      const calls = b[0].calls;
      if (!Array.isArray(calls) || !calls.length || calls.length > 4) return '1 to 4 calls';
      for (const c of calls) {
        if (!keys(c, ['from', 'to', 'data', 'value', 'gas', 'maxFeePerGas', 'maxPriorityFeePerGas']) || !ADDR.test(String(c.from)) || !ADDR.test(String(c.to))) return 'each call needs from and to';
        if (c.data !== undefined && !DATA.test(String(c.data))) return 'bad call data';
        if (c.value !== undefined && !QTY.test(String(c.value))) return 'bad value';
        for (const k of ['gas', 'maxFeePerGas', 'maxPriorityFeePerGas']) if (c[k] !== undefined && !QTY.test(String(c[k]))) return `bad ${k}`;
        if (c.gas !== undefined && BigInt(c.gas) > MAX_SIM_GAS) return `gas above ${MAX_SIM_GAS}`;
      }
      return undefined;
    }
    case 'eth_getStorageAt': // W-suite A2: the standard proxy slots (who can change a token's code)
      return params.length === 3 && ADDR.test(String(params[0])) && TOPIC.test(String(params[1])) && isTag(params[2]) ? undefined : 'expected [address, slot, block]';
    case 'eth_getBalance': case 'eth_getTransactionCount': case 'eth_getCode':
      return params.length === 2 && ADDR.test(String(params[0])) && isTag(params[1]) ? undefined : 'expected [address, block]';
    case 'eth_call': {
      const [tx, tag] = params as [any, unknown];
      // No from, value, gas or state overrides: a plain read of a contract.
      return params.length === 2 && keys(tx, ['to', 'data']) && ADDR.test(String(tx.to)) && DATA.test(String(tx.data)) && isTag(tag) ? undefined : 'expected [{to, data}, block]';
    }
    case 'eth_getLogs': {
      const f = params[0] as any;
      if (params.length !== 1 || !keys(f, ['fromBlock', 'toBlock', 'address', 'topics'])) return 'expected [filter]';
      if (!QTY.test(String(f.fromBlock)) || !QTY.test(String(f.toBlock))) return 'fromBlock and toBlock must be numbers';
      const span = BigInt(f.toBlock) - BigInt(f.fromBlock);
      if (span < 0n || span > BigInt(MAX_LOG_SPAN)) return `block range must be 0 to ${MAX_LOG_SPAN}`;
      // A log search must name the contracts (at most 20): free public nodes refuse open-ended topic scans, and it keeps
      // each search small.
      const addrs = Array.isArray(f.address) ? f.address : [f.address];
      if (!addrs.length || addrs.length > 20 || !addrs.every((a: unknown) => typeof a === 'string' && ADDR.test(a))) return 'a log search needs 1 to 20 contract addresses';
      const topicOk = (t: unknown) => t === null || (typeof t === 'string' && TOPIC.test(t)) || (Array.isArray(t) && t.length >= 1 && t.length <= 4 && t.every((x) => typeof x === 'string' && TOPIC.test(x)));
      if (f.topics !== undefined && (!Array.isArray(f.topics) || f.topics.length > 4 || !f.topics.every(topicOk))) return 'bad topics';
      return undefined;
    }
    default: return 'method not allowed (read-only)';
  }
}

export interface ChainReadDeps { fetchImpl?: typeof fetch; specs?: Record<string, ChainSpec>; perMin?: number; concurrent?: number; timeoutMs?: number; sourceRegistry?: string }

/** W2: public source-code registry (no account, no key) asked whether a contract's source is published and matches
 *  the deployed code. Overridable with R0_SOURCE_REGISTRY. */
export const SOURCE_REGISTRY = process.env.R0_SOURCE_REGISTRY ?? 'https://sourcify.dev/server';
export const MAX_SOURCE_ADDRS = 8;
export type SourceMatch = 'exact' | 'match' | 'none' | 'unknown';

/** The node calls behind /chain/read, shared with r0's own server-side reads (X402-report). */
function rpcOf(d: ChainReadDeps) {
  const fetchImpl = d.fetchImpl ?? fetch;
  async function rpcBatch(spec: ChainSpec, calls: Call[]): Promise<{ result?: unknown; error?: string }[]> {
    const body = calls.map((c, i) => ({ jsonrpc: '2.0', id: i, method: c.method, params: c.params }));
    const r = await fetchImpl(spec.rpc, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(d.timeoutMs ?? 15_000), redirect: 'error',
    });
    if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new Error(`rpc ${r.status}`); }
    const text = await r.text();
    if (text.length > 4_000_000) throw new Error('rpc answer too large');
    const j = JSON.parse(text);
    const arr: any[] = Array.isArray(j) ? j : [j];
    return calls.map((_, i) => {
      const x = arr.find((y) => y && y.id === i);
      if (!x) return { error: 'no answer' };
      if (x.error) return { error: String(x.error.message ?? 'rpc error').slice(0, 200) };
      if (calls[i].method === 'eth_getBlockByNumber') return x.result ? { result: { number: x.result.number, timestamp: x.result.timestamp } } : { error: 'no such block' };
      // W-suite: only what the explainer needs, so a large answer cannot fill the page
      if (calls[i].method === 'eth_getTransactionByHash') { const t = x.result; return t ? { result: { hash: t.hash, from: t.from, to: t.to, value: t.value, input: t.input, nonce: t.nonce, blockNumber: t.blockNumber, chainId: t.chainId } } : { error: 'no such transaction' }; }
      if (calls[i].method === 'eth_simulateV1') { const blk = Array.isArray(x.result) ? x.result[0] : undefined; return blk ? { result: trimSimulation(blk.calls) } : { error: 'no simulation result' }; }
      return { result: x.result };
    });
  }

  /** The public nodes behind one address are not all alike: measured 2026-12-21, about one in six log searches is refused
   *  by a node without the recent history, and the same request passes a moment later. All calls here are reads, so
   *  asking again is safe. */
  async function rpcRetry(spec: ChainSpec, calls: Call[]): ReturnType<typeof rpcBatch> {
    for (let i = 0; ; i++) {
      try { return await rpcBatch(spec, calls); } catch (e) {
        if (i >= 2 || !/^rpc (403|429|5\d\d)$/.test((e as Error).message)) throw e;
        await new Promise((ok) => setTimeout(ok, 150 * (i + 1)));
      }
    }
  }

  return { rpcBatch, rpcRetry };
}

/** Several batches of at most BATCH calls; one refused batch does not throw away the others (its calls come back as
 *  errors, shown as "not read"). Throws only when no batch was answered. */
async function readAll(rpcRetry: ReturnType<typeof rpcOf>['rpcRetry'], spec: ChainSpec, calls: Call[]) {
  const parts: Promise<{ result?: unknown; error?: string }[]>[] = [];
  for (let i = 0; i < calls.length; i += BATCH) parts.push(rpcRetry(spec, calls.slice(i, i + BATCH)));
  const done = await Promise.allSettled(parts);
  if (done.every((x) => x.status === 'rejected')) throw new Error('no batch was answered');
  return done.flatMap((x, k) => (x.status === 'fulfilled' ? x.value : calls.slice(k * BATCH, (k + 1) * BATCH).map(() => ({ error: 'the chain provider did not answer' }))));
}

async function sourceMatch(fetchImpl: typeof fetch, registry: string, chainId: number, a: string, timeoutMs = 10_000): Promise<{ address: string; match: SourceMatch }> {
  try {
    const x = await fetchImpl(`${registry}/v2/contract/${chainId}/${a}`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error', headers: { accept: 'application/json' } });
    if (x.status === 404) return { address: a, match: 'none' };
    if (!x.ok) return { address: a, match: 'unknown' };
    const j: any = JSON.parse((await x.text()).slice(0, 20_000));
    const m = j?.match ?? j?.runtimeMatch;
    return { address: a, match: m === 'exact_match' || m === 'perfect' ? 'exact' : m === 'match' || m === 'partial' ? 'match' : m === null || m === undefined ? 'none' : 'unknown' };
  } catch { return { address: a, match: 'unknown' }; }
}

/** X402-report: r0's server reads public chain data for itself (no user IP is involved: the caller paid r0 to look the
 *  address up). Same allow list and shapes as /chain/read, so nothing here can sign, send or change state. */
export function directReader(d: ChainReadDeps = {}) {
  const specs = d.specs ?? chainSpecs();
  const { rpcRetry } = rpcOf(d);
  return async (chain: string, calls: Call[]): Promise<{ result?: unknown; error?: string }[]> => {
    const spec = Object.hasOwn(specs, chain) ? specs[chain] : undefined;
    if (!spec) throw new Error(`unknown chain ${chain}`);
    for (const [i, c] of calls.entries()) { const e = checkCall(c); if (e) throw new Error(`call ${i}: ${e}`); }
    const out: { result?: unknown; error?: string }[] = [];
    for (let i = 0; i < calls.length; i += MAX_CALLS) out.push(...await readAll(rpcRetry, spec, calls.slice(i, i + MAX_CALLS)));
    return out;
  };
}

export function directSource(d: ChainReadDeps = {}) {
  const specs = d.specs ?? chainSpecs(), fetchImpl = d.fetchImpl ?? fetch, registry = (d.sourceRegistry ?? SOURCE_REGISTRY).replace(/\/$/, '');
  return async (chain: string, addresses: string[]) => {
    const spec = specs[chain];
    if (!spec) throw new Error(`unknown chain ${chain}`);
    return Promise.all(addresses.slice(0, MAX_SOURCE_ADDRS).filter((a) => ADDR.test(a)).map((a) => sourceMatch(fetchImpl, registry, spec.id, a, d.timeoutMs)));
  };
}

export function chainReadRoutes(d: ChainReadDeps = {}) {
  const specs = d.specs ?? chainSpecs();
  const fetchImpl = d.fetchImpl ?? fetch;
  const { rpcRetry } = rpcOf(d);
  const gate = new Gate(d.perMin ?? 300, d.concurrent ?? 12);
  const busy = () => json(503, { error: 'busy, try again in a minute' }, { 'retry-after': '30' });

  const read = async (r: Req): Promise<Res> => {
    // The point of this route is that no RPC provider sees the user's IP next to their addresses; a direct request
    // would show r0 the IP together with the addresses, so it is refused.
    if (r.via !== 'ohttp') return json(403, { error: 'chain reads only through the relay' });
    let q: { chain?: string; calls?: unknown[] };
    try { q = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
    const spec = typeof q.chain === 'string' && Object.hasOwn(specs, q.chain) ? specs[q.chain] : undefined;
    if (!spec) return json(400, { error: `chain must be one of ${Object.keys(specs).join(', ')}` });
    if (!Array.isArray(q.calls) || q.calls.length < 1 || q.calls.length > MAX_CALLS) return json(400, { error: `1 to ${MAX_CALLS} calls` });
    for (const [i, c] of q.calls.entries()) { const e = checkCall(c); if (e) return json(400, { error: `call ${i}: ${e}` }); }
    const calls = q.calls.map((c: any) => ({ method: c.method, params: c.params }));
    return gate.run(async () => {
      const t = Date.now();
      try {
        const results = await readAll(rpcRetry, spec, calls);
        log({ event: 'chain_read', chain: q.chain, count: calls.length, ms: Date.now() - t });
        return json(200, { chain: q.chain, chainId: spec.id, results }, { 'cache-control': 'no-store' });
      } catch {
        log({ event: 'chain_read', chain: q.chain, count: calls.length, status: 502 });
        return json(502, { error: 'the chain provider did not answer' });
      }
    }, busy);
  };

  // W2: is the source of these contracts published? Only the match level goes back (no source, no metadata), so a
  // registry answer cannot put text in front of the model. Same rules as reads: only through the relay, nothing logged
  // but the count.
  const registry = (d.sourceRegistry ?? SOURCE_REGISTRY).replace(/\/$/, '');
  const source = async (r: Req): Promise<Res> => {
    if (r.via !== 'ohttp') return json(403, { error: 'chain reads only through the relay' });
    let q: { chain?: string; addresses?: unknown[] };
    try { q = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
    const spec = typeof q.chain === 'string' && Object.hasOwn(specs, q.chain) ? specs[q.chain] : undefined;
    if (!spec) return json(400, { error: `chain must be one of ${Object.keys(specs).join(', ')}` });
    if (!Array.isArray(q.addresses) || q.addresses.length < 1 || q.addresses.length > MAX_SOURCE_ADDRS || !q.addresses.every((a) => typeof a === 'string' && ADDR.test(a))) return json(400, { error: `1 to ${MAX_SOURCE_ADDRS} addresses` });
    const addrs = q.addresses as string[];
    return gate.run(async () => {
      const results = await Promise.all(addrs.map((a) => sourceMatch(fetchImpl, registry, spec.id, a, d.timeoutMs)));
      log({ event: 'chain_source', chain: q.chain, count: addrs.length });
      return json(200, { chain: q.chain, results }, { 'cache-control': 'no-store' });
    }, busy);
  };

  return {
    'POST /chain/read': read,
    'POST /chain/source': source,
    /** Which provider answers each chain, so the app and docs can say it. */
    'GET /chain/providers': async () => json(200, Object.fromEntries(Object.entries(specs).map(([k, s]) => [k, { chainId: s.id, name: s.name, provider: s.provider }]))),
  };
}
