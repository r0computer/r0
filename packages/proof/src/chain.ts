// X1 Proof Explorer: reads r0's two contracts from the visitor's device. Nothing here asks an r0 server.
// Public nodes disagree about what they serve (range limits, old history), so every read has a second node.
// MAIN1: Base mainnet since 2026-12-21 (the default); ?net=sepolia shows the Base Sepolia history before it.

import { ANCHOR_CHAINS, ANCHORED_AT, ROOT_ANCHORED, BASE_MAINNET, BASE_SEPOLIA } from '../../attest/src/anchorCheck.ts';

export interface Node { name: string; url: string; /** blocks per log query; 0: not used for logs */ span: number; /** log queries per request */ group: number;
  /** calls this node takes per second; more in one second come back as errors (base.org: "25/second request limit reached") */ perSec?: number }
/** Calls per request for the contract's storage: fits under every node's per-second limit. */
export const STATE_CHUNK = 20;
export interface Net {
  key: 'base' | 'sepolia'; id: number; name: string; test: boolean; since: string;
  anchor: string; registry: string; deployBlock: number; explorer: string; sources: string; nodes: Node[];
  /** where the receipt checker's list of batches is on this site */ batchesFile: string; storageKey: string;
}
export const NETS: Record<'base' | 'sepolia', Net> = {
  base: {
    key: 'base', id: BASE_MAINNET, name: 'Base', test: false, since: '2026-12-21',
    anchor: ANCHOR_CHAINS[BASE_MAINNET].contract, registry: '0x3c3d12edac23316012b639f14998db8c6f891880', deployBlock: 73_516_344,
    explorer: 'https://basescan.org', sources: 'https://repo.sourcify.dev/8453', batchesFile: '/batches-8453.json', storageKey: 'r0-proof-8453-v1',
    nodes: [
      { name: 'mainnet.base.org', url: 'https://mainnet.base.org', span: 0, group: 0, perSec: 20 },
      { name: 'publicnode.com', url: 'https://base-rpc.publicnode.com', span: 50_000, group: 20 },
      { name: 'tenderly.co', url: 'https://base.gateway.tenderly.co', span: 10_000, group: 3 },
    ],
  },
  sepolia: {
    key: 'sepolia', id: BASE_SEPOLIA, name: 'Base Sepolia', test: true, since: '2026-12-20',
    anchor: ANCHOR_CHAINS[BASE_SEPOLIA].contract, registry: '0x960fbb82430dc8b908d8413f8e0b5ca482b6e3ef', deployBlock: 74_406_676,
    explorer: 'https://sepolia.basescan.org', sources: 'https://repo.sourcify.dev/84532', batchesFile: '/batches.json', storageKey: 'r0-proof-v1',
    nodes: [
      { name: 'sepolia.base.org', url: 'https://sepolia.base.org', span: 0, group: 0, perSec: 20 },
      { name: 'publicnode.com', url: 'https://base-sepolia-rpc.publicnode.com', span: 50_000, group: 20 },
      { name: 'tenderly.co', url: 'https://base-sepolia.gateway.tenderly.co', span: 90_000, group: 3 },
    ],
  },
};
export const netFrom = (search: string): Net => /(?:^|[?&])net=sepolia(?:&|$)/.test(search) ? NETS.sepolia : NETS.base;
/** The chain this page shows. */
export const NET = netFrom(typeof location === 'undefined' ? '' : location.search);
export const netOf = (chainId: number): Net => (chainId === BASE_SEPOLIA ? NETS.sepolia : NETS.base);

// Function selectors and event topics (checked against the contract's ABI in test/chain.test.ts).
export const SEL = { batches: '0xcfdf677e', count: '0x06661abd', get: '0x9507d39a', anchoredAt: ANCHORED_AT };
export const TOPIC = {
  anchored: ROOT_ANCHORED,
  recorded: '0xf4ba39b94584be5000094c44e8cbb4c1f6416125b36a4401daef8343c71a2b2c',
};
/** r0 stores the head of its public key log with the same contract, as a batch with 0 receipts. The first one (block
 *  74406795) was sent before that rule and carries the log's size instead, so it is named here. */
export const FIRST_KEY_LOG_HEAD = '0xf4a461741bbcaddedfc644ce402854ba70289d72e4efce4fdca5c75c3bf5d83b';


export interface Batch { batch: number; root: string; receipts: number; keyLog: boolean; block: number; tx: string; /** unix seconds from the contract's own storage; 0: not confirmed yet */ time: number }
export interface Enclave { id: number; measurement: string; mrtd: string; provider: string; model: string; time: number; method: number; tx?: string }

type Call = { method: string; params: unknown[] };

/** Multicall3: deployed at this address on Base and Base Sepolia (and most chains); it only forwards read calls here. */
export const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
const MULTI_FROM = 60, MULTI_CHUNK = 250;
const word = (n: number) => n.toString(16).padStart(64, '0');
/** aggregate3((address,bool,bytes)[]) with allowFailure false, every call to `to` with 36 bytes of call data. */
export function encodeAggregate3(to: string, datas: string[]): string {
  const n = datas.length, tuple = 32 * 6; // target, allowFailure, offset, length, 64 bytes of data
  let head = '', body = '';
  datas.forEach((d, i) => {
    const b = d.slice(2).toLowerCase();
    if (b.length !== 72) throw new Error('call data of 36 bytes expected');
    head += word(32 * n + i * tuple);
    body += to.slice(2).toLowerCase().padStart(64, '0') + word(0) + word(96) + word(36) + b.padEnd(128, '0');
  });
  return '0x82ad56cb' + word(32) + word(n) + head + body;
}
/** (bool success, bytes returnData)[]: each result word, refused when any call failed or the shape is off. */
export function decodeAggregate3(x: unknown, n: number): string[] {
  if (!isHex(x)) throw new Error('not hex');
  const h = x.slice(2), at = (byte: number) => { const w = h.slice(byte * 2, byte * 2 + 64); if (w.length !== 64) throw new Error('short answer'); return w; };
  const int = (byte: number) => { const v = Number(BigInt('0x' + at(byte))); if (!Number.isSafeInteger(v) || v > h.length / 2) throw new Error('bad offset'); return v; };
  const arr = int(0);
  if (int(arr) !== n) throw new Error('wrong number of results');
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const t = arr + 32 + int(arr + 32 + i * 32);
    if (BigInt('0x' + at(t)) !== 1n) throw new Error('a call failed');
    const d = t + int(t + 32);
    if (int(d) !== 32) throw new Error('unexpected result length');
    out.push('0x' + at(d + 32));
  }
  return out;
}
const hex = (n: number) => '0x' + n.toString(16);
const isHex = (x: unknown): x is string => typeof x === 'string' && /^0x[0-9a-fA-F]*$/.test(x);
export const toNum = (x: unknown): number => {
  if (!isHex(x) || x.length < 3) throw new Error('the node sent something that is not a number');
  const n = Number(BigInt(x));
  if (!Number.isSafeInteger(n)) throw new Error('number out of range');
  return n;
};

/** Sends all calls to one node as one request. Any failed call fails the whole request (the next node is asked). */
async function ask(node: Node, calls: Call[], f: typeof fetch): Promise<unknown[]> {
  const res = await f(node.url, {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.timeout(12_000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(calls.map((c, id) => ({ jsonrpc: '2.0', id, ...c }))),
  });
  if (!res.ok) throw new Error(`${node.name} answered ${res.status}`);
  const list = await res.json();
  if (!Array.isArray(list)) throw new Error(`${node.name} refused the request`);
  const out: unknown[] = new Array(calls.length);
  const seen = new Set<number>();
  for (const x of list) if (x && Number.isInteger(x.id) && x.id >= 0 && x.id < calls.length && x.error === undefined && x.result != null) { out[x.id] = x.result; seen.add(x.id); }
  if (seen.size !== calls.length) throw new Error(`${node.name}: ${String(list.find((x: any) => x?.error)?.error?.message ?? 'incomplete answer').slice(0, 120)}`);
  return out;
}

export class Reader {
  /** The node that answered last, per kind of read, for the page to name. */
  used = { state: '', logs: '' };
  private nodes: Node[];
  private sent = new Map<string, { log: { t: number; n: number }[]; queue: Promise<void> }>();
  constructor(readonly net: Net = NET, private f: typeof fetch = (...a) => fetch(...a), nodes?: Node[], private wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), private now = () => performance.now()) { this.nodes = nodes ?? net.nodes; }

  /** Waits until `n` more calls fit in the node's last second. Requests to one node take turns, so two reads that run
   *  at the same time cannot pass the limit together. */
  private pace(node: Node, n: number): Promise<void> {
    const max = node.perSec;
    if (!max) return Promise.resolve();
    const s = this.sent.get(node.url) ?? { log: [], queue: Promise.resolve() };
    this.sent.set(node.url, s);
    const turn = s.queue.then(async () => {
      for (;;) {
        const t = this.now();
        s.log = s.log.filter((x) => t - x.t < 1000);
        if (!s.log.length || s.log.reduce((a, x) => a + x.n, 0) + n <= max) { s.log.push({ t, n }); return; }
        await this.wait(Math.max(1, s.log[0].t + 1000 - t));
      }
    });
    s.queue = turn;
    return turn;
  }
  /** Calls the node still takes in this second (Infinity: no known limit). */
  private room(node: Node): number {
    if (!node.perSec) return Infinity;
    const t = this.now(), log = (this.sent.get(node.url)?.log ?? []).filter((x) => t - x.t < 1000);
    return node.perSec - log.reduce((a, x) => a + x.n, 0);
  }
  /** Nodes with room for `n` calls first, so a read goes to the next node instead of waiting for the busy one. */
  private byRoom(n: number): Node[] { return [...this.nodes.filter((x) => this.room(x) >= n), ...this.nodes.filter((x) => this.room(x) < n)]; }
  private async send(node: Node, calls: Call[]) { await this.pace(node, calls.length); return ask(node, calls, this.f); }

  private async first<T>(kind: 'state' | 'logs', nodes: Node[], run: (n: Node) => Promise<T>): Promise<T> {
    let err: unknown;
    // Two rounds: a public node that is busy for a second should not leave the page empty.
    for (let round = 0; round < 2; round++) {
      for (const n of nodes) {
        try { const r = await run(n); this.used[kind] = n.name; return r; } catch (e) { err = e; }
      }
      if (!round) await this.wait(1500);
    }
    throw err instanceof Error ? err : new Error('no node answered');
  }

  private state(calls: Call[]) { return this.first('state', this.byRoom(calls.length), (n) => this.send(n, calls)); }
  private call(to: string, data: string): Call { return { method: 'eth_call', params: [{ to, data }, 'latest'] }; }

  /** One read, from the first node that answers. */
  async rpc(method: string, params: unknown[]): Promise<unknown> { return (await this.state([{ method, params }]))[0]; }

  /** Newest block (number, time) and both counters. */
  async head(): Promise<{ block: number; time: number; batches: number; enclaves: number }> {
    const [b, n, e] = await this.state([{ method: 'eth_getBlockByNumber', params: ['latest', false] }, this.call(this.net.anchor, SEL.batches), this.call(this.net.registry, SEL.count)]);
    const blk = b as { number?: unknown; timestamp?: unknown };
    return { block: toNum(blk.number), time: toNum(blk.timestamp), batches: toNum(n), enclaves: toNum(e) };
  }

  /** The time the contract itself stores for each root (0 when it does not know the root). ANCHOR-1min (9): with a
   *  batch a minute a first visit can have thousands of roots to confirm; many are read in one call through Multicall3
   *  (the same address on every OP-stack chain), one call per root only when that fails. */
  async anchoredAt(roots: string[]): Promise<number[]> {
    if (roots.length > MULTI_FROM) try {
      const out: number[] = [];
      for (let i = 0; i < roots.length; i += MULTI_CHUNK) {
        const part = roots.slice(i, i + MULTI_CHUNK);
        const [r] = await this.state([this.call(MULTICALL3, encodeAggregate3(this.net.anchor, part.map((x) => SEL.anchoredAt + x.slice(2))))]);
        const got = decodeAggregate3(r, part.length);
        out.push(...got.map(toNum));
      }
      return out;
    } catch { /* one by one below */ }
    const out: number[] = [];
    for (let i = 0; i < roots.length; i += STATE_CHUNK) out.push(...(await this.state(roots.slice(i, i + STATE_CHUNK).map((r) => this.call(this.net.anchor, SEL.anchoredAt + r.slice(2))))).map(toNum));
    return out;
  }

  async enclaves(count: number): Promise<Enclave[]> {
    const out: Enclave[] = [];
    for (let i = 0; i < count; i += STATE_CHUNK) {
      const ids = Array.from({ length: Math.min(STATE_CHUNK, count - i) }, (_, k) => i + k);
      (await this.state(ids.map((id) => this.call(this.net.registry, SEL.get + id.toString(16).padStart(64, '0'))))).forEach((r, k) => out.push(decodeRecord(ids[k], r)));
    }
    return out;
  }

  /** Events of both contracts in [from, to], newest part first. `onPart` gets each part as it arrives. */
  async events(from: number, to: number, onPart: (p: { batches: Batch[]; records: { id: number; tx: string }[]; from: number }) => void): Promise<void> {
    const nodes = this.nodes.filter((n) => n.span > 0);
    let end = to;
    while (end >= from) {
      const part = await this.first('logs', nodes, async (n) => {
        const calls: Call[] = [];
        let lo = end + 1;
        while (lo > from && calls.length < n.group) {
          const hi = lo - 1; lo = Math.max(from, hi - n.span + 1);
          calls.push({ method: 'eth_getLogs', params: [{ address: [this.net.anchor, this.net.registry], topics: [[TOPIC.anchored, TOPIC.recorded]], fromBlock: hex(lo), toBlock: hex(hi) }] });
        }
        return { ...decodeLogs((await this.send(n, calls)).flat(), lo, end, this.net), from: lo };
      });
      onPart(part);
      end = part.from - 1;
    }
  }
}

export function decodeLogs(logs: unknown[], from: number, to: number, net: Net = NET): { batches: Batch[]; records: { id: number; tx: string }[] } {
  const ANCHOR = net.anchor, REGISTRY = net.registry;
  const batches: Batch[] = [], records: { id: number; tx: string }[] = [];
  for (const l of logs as any[]) {
    if (!l || l.removed === true || !Array.isArray(l.topics)) continue;
    const block = toNum(l.blockNumber), tx = String(l.transactionHash).toLowerCase(), addr = String(l.address).toLowerCase();
    if (block < from || block > to || !/^0x[0-9a-f]{64}$/.test(tx)) throw new Error('the node sent an event that was not asked for');
    if (addr === ANCHOR && l.topics[0] === TOPIC.anchored) {
      const root = String(l.topics[2]).toLowerCase(), n = toNum(l.data);
      if (!/^0x[0-9a-f]{64}$/.test(root)) throw new Error('malformed event');
      const keyLog = n === 0 || (net.key === 'sepolia' && root === FIRST_KEY_LOG_HEAD);
      batches.push({ batch: toNum(l.topics[1]), root, receipts: keyLog ? 0 : n, keyLog, block, tx, time: 0 });
    } else if (addr === REGISTRY && l.topics[0] === TOPIC.recorded) records.push({ id: toNum(l.topics[1]), tx });
  }
  return { batches, records };
}

/** ABI decoding of R0AttestationRegistry.get(id): one dynamic tuple. Every offset is checked against the data. */
export function decodeRecord(id: number, data: unknown): Enclave {
  if (!isHex(data)) throw new Error('malformed record');
  const d = data.slice(2);
  const word = (at: number) => { const w = d.slice(at * 2, at * 2 + 64); if (w.length !== 64) throw new Error('malformed record'); return w; };
  const num = (at: number) => toNum('0x' + word(at));
  const t = num(0);
  const bytes = (slot: number) => { const p = t + num(t + slot * 32), n = num(p); const b = d.slice((p + 32) * 2, (p + 32 + n) * 2); if (n > 4096 || b.length !== n * 2) throw new Error('malformed record'); return b; };
  const text = (slot: number) => new TextDecoder().decode(Uint8Array.from(bytes(slot).match(/../g) ?? [], (x) => parseInt(x, 16))).replace(/[^\x20-\x7e]/g, '?').slice(0, 128);
  return { id, measurement: word(t), mrtd: bytes(3), provider: text(4), model: text(5), time: num(t + 6 * 32), method: num(t + 7 * 32) };
}

/** "Qwen/Qwen3-VL-30B" -> "Qwen". */
export function familyOf(model: string): string {
  const p = model.includes('/') ? model.slice(0, model.indexOf('/')) : model;
  return ({ 'deepseek-ai': 'DeepSeek', 'z-ai': 'GLM', zai: 'GLM', moonshotai: 'Kimi', 'meta-llama': 'Llama', mistralai: 'Mistral' } as Record<string, string>)[p] ?? p;
}

// What a device already read stays true: anchored batches never change. Kept on the device so a second visit asks only
// for newer blocks. Only blocks at least CONFIRMED old are kept, and only a complete read from the first block on.
const CONFIRMED = 1500;
export interface Saved { upTo: number; batches: Batch[]; records: { id: number; tx: string }[] }
export function load(s: Pick<Storage, 'getItem'>, net: Net = NET): Saved | undefined {
  try {
    const j = JSON.parse(s.getItem(net.storageKey) ?? '');
    const ok = Number.isSafeInteger(j.upTo) && j.upTo >= net.deployBlock && Array.isArray(j.batches) && Array.isArray(j.records)
      && j.batches.every((b: any) => Number.isSafeInteger(b.batch) && /^0x[0-9a-f]{64}$/.test(b.root) && Number.isSafeInteger(b.receipts) && typeof b.keyLog === 'boolean' && Number.isSafeInteger(b.block) && b.block <= j.upTo && /^0x[0-9a-f]{64}$/.test(b.tx) && b.time > 0)
      && j.records.every((r: any) => Number.isSafeInteger(r.id) && /^0x[0-9a-f]{64}$/.test(r.tx));
    return ok ? j : undefined;
  } catch { return undefined; }
}
export function save(s: Pick<Storage, 'setItem'>, head: number, batches: Batch[], records: { id: number; tx: string }[], net: Net = NET): void {
  const upTo = head - CONFIRMED;
  const old = batches.filter((b) => b.block <= upTo);
  if (upTo < net.deployBlock || old.some((b) => !b.time)) return;
  try { s.setItem(net.storageKey, JSON.stringify({ upTo, batches: old, records })); } catch { /* private window or full: read again next time */ }
}
