// PHALA-relay2: a stand-in for Base as the device reads it for the enclave relay: r0's dstack app contract, owned by
// r0's delay contract (contracts/src/R0RelayDelay.sol, with its real runtime code so the code hash matches). Plain
// JavaScript so the unit tests and the browser-test stack (tests/browser/phalarelay-stack.sh) share it. Tests only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keccak_256 } from '@noble/hashes/sha3.js';

export const DELAY_CODE = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/R0RelayDelay.runtime.hex'), 'utf8').trim();
export const DELAY_ADDR = '0x' + 'de'.repeat(20);
export const OWNER = '0x638F3ddC0D44Eb30CBc999de1700D96Fe40195B7';
const sel = (s) => Buffer.from(keccak_256(Buffer.from(s))).toString('hex').slice(0, 8);
const w = (x) => BigInt(x).toString(16).padStart(64, '0');
const addr = (a) => a.slice(2).toLowerCase().padStart(64, '0');
export const TOPIC_ANNOUNCED = '0x' + Buffer.from(keccak_256(Buffer.from('HashAnnounced(bytes32,uint64,string)'))).toString('hex');

/** ABI (bytes32[] or bytes[], uint64[]). */
function lists(first, second, bytes) {
  const n = first.length;
  let a = w(n);
  if (!bytes) a += first.map((h) => h.padStart(64, '0')).join('');
  else {
    const parts = first.map((d) => w(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'));
    let off = 32 * n;
    for (const p of parts) { a += w(off); off += p.length / 2; }
    a += parts.join('');
  }
  const b = w(n) + second.map(w).join('');
  return '0x' + w(64) + w(64 + a.length / 2) + a + b;
}
function logData(readyAt, source) {
  const s = Buffer.from(source).toString('hex');
  return '0x' + w(readyAt) + w(64) + w(s.length / 2) + s.padEnd(Math.ceil(s.length / 64) * 64 || 0, '0');
}

/**
 * @param {{ app: string, compose: string, owner?: string, appOwner?: string, code?: string, delaySeconds?: number,
 *   announcedAt?: number, allowedAt?: number, waiting?: { hash: string, readyAt: number, block?: number, tx?: string, source?: string }[],
 *   changes?: { data: string, readyAt: number }[], allowed?: boolean }} o
 */
export function fakeRelayChain(o) {
  const ann = o.announcedAt ?? 1_798_934_400 - 3 * 86400, all = o.allowedAt ?? 1_798_934_400; // allowed 3 January 2027
  const waiting = o.waiting ?? [];
  const S = {
    allowed: sel('allowedComposeHashes(bytes32)'), owner: sel('owner()'), app: sel('app()'), delay: sel('DELAY()'),
    announcedAt: sel('announcedAt(bytes32)'), allowedAt: sel('allowedAt(bytes32)'), announcedBlock: sel('announcedBlock(bytes32)'),
    waiting: sel('waiting()'), changes: sel('waitingChangeList()'),
  };
  const calls = [];
  /** eth_call */
  function call(to, data) {
    const t = to.toLowerCase(), d = data.replace(/^0x/, '').toLowerCase(), s = d.slice(0, 8), arg = d.slice(8);
    calls.push(s);
    if (t === o.app.toLowerCase()) {
      if (s === S.allowed) return '0x' + w(arg === o.compose && o.allowed !== false ? 1 : 0);
      if (s === S.owner) return '0x' + addr(o.appOwner ?? DELAY_ADDR);
      return '0x';
    }
    if (t === DELAY_ADDR) {
      if (s === S.app) return '0x' + addr(o.app);
      if (s === S.delay) return '0x' + w(o.delaySeconds ?? 172800);
      if (s === S.owner) return '0x' + addr(o.owner ?? OWNER);
      if (s === S.announcedAt) return '0x' + w(arg === o.compose ? ann : (waiting.find((x) => x.hash === arg)?.readyAt ?? 172800) - 172800);
      if (s === S.allowedAt) return '0x' + w(arg === o.compose ? all : 0);
      if (s === S.announcedBlock) return '0x' + w(waiting.find((x) => x.hash === arg)?.block ?? 0);
      if (s === S.waiting) return lists(waiting.map((x) => x.hash), waiting.map((x) => x.readyAt), false);
      if (s === S.changes) return lists((o.changes ?? []).map((x) => x.data.replace(/^0x/, '')), (o.changes ?? []).map((x) => x.readyAt), true);
      return '0x';
    }
    return '0x';
  }
  /** eth_getCode / eth_getLogs */
  function read(method, params) {
    if (method === 'eth_getCode') return String(params[0]).toLowerCase() === DELAY_ADDR ? '0x' + (o.code ?? DELAY_CODE) : '0x';
    if (method === 'eth_getLogs') {
      const f = params[0];
      const x = waiting.find((y) => '0x' + y.hash === f.topics?.[1] && y.block === Number(f.fromBlock));
      return x ? [{ address: DELAY_ADDR, blockNumber: f.fromBlock, transactionHash: x.tx ?? '0x' + 'ab'.repeat(32), topics: [TOPIC_ANNOUNCED, '0x' + x.hash], data: logData(x.readyAt, x.source ?? '') }] : [];
    }
    throw new Error(`method ${method} not in the fake`);
  }
  /** One JSON-RPC call (the shape of /chain/read and of a node). */
  function rpc(method, params) {
    if (method === 'eth_call') return call(params[0].to, params[0].data);
    if (method === 'eth_chainId') return '0x2105';
    if (method === 'eth_blockNumber') return '0x1';
    return read(method, params);
  }
  return { call, read, rpc, calls };
}
