#!/usr/bin/env node
// r0 track lists (experimental): build a public list of Base addresses from launch logs at a
// fixed block, so anyone can rerun it and get the same list and the same root.
//
//   node tools/track-list.mjs scan  [--rpc URL] [--cache DIR]   read the launch logs (resumable)
//   node tools/track-list.mjs build [--cache DIR] [--out DIR]   make the band lists + roots
//
// Source: the Clanker v4.0 factory on Base (closed to new launches), event TokenCreated,
// topic2 = tokenAdmin (the admin named at launch; msgSender is often a bot, so it is not used).
// Range: the factory's first block to FIXED_BLOCK. Nothing about any one address is ever asked:
// every log of the factory is read in bulk.
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const SOURCE = {
  chainId: 8453,
  factory: '0xE85A59c628F7d27878ACeB4bf3b35733630083a9',
  event: 'TokenCreated(address,address,address,string,string,string,string,string,int24,address,bytes32,address,address,address,uint256,address[])',
  topic0: '0x9299d1d1a88d8e1abdc591ae7a167a6bc63a8f17d695804e9091ee33aa89fb67',
  firstBlock: 31526699, // code appears here (2025-06-13)
  fixedBlock: 74700000, // lists are read up to and including this block
};
const WINDOW = 10000;

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(url, method, params) {
  for (let i = 0; i < 10; i++) {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    } catch { await sleep(2000 * (i + 1)); continue; }
    if (res.status === 429 || res.status >= 500) { await sleep(2000 * (i + 1)); continue; }
    const r = await res.json();
    if (r.error) { if (i < 9 && /limit|rate|timeout/i.test(r.error.message || '')) { await sleep(2000 * (i + 1)); continue; } throw new Error(method + ': ' + JSON.stringify(r.error)); }
    return r.result;
  }
  throw new Error(method + ': gave up after retries');
}

// One window; split in halves when the node says it holds too many results for one answer.
async function logsIn(url, b, e) {
  try {
    return await rpc(url, 'eth_getLogs', [{ address: SOURCE.factory, topics: [SOURCE.topic0], fromBlock: '0x' + b.toString(16), toBlock: '0x' + e.toString(16) }]);
  } catch (err) {
    if (e <= b || !/more than|too many|limit exceeded|response size/i.test(String(err.message))) throw err;
    const m = Math.floor((b + e) / 2);
    return [...(await logsIn(url, b, m)), ...(await logsIn(url, m + 1, e))];
  }
}

async function scan(url, cache) {
  mkdirSync(cache, { recursive: true });
  for (let b = SOURCE.firstBlock; b <= SOURCE.fixedBlock; b += WINDOW) {
    const e = Math.min(b + WINDOW - 1, SOURCE.fixedBlock);
    const f = join(cache, `${b}.json`);
    if (existsSync(f)) continue;
    const logs = await logsIn(url, b, e);
    const rows = logs.map((l) => {
      if (l.address.toLowerCase() !== SOURCE.factory.toLowerCase() || l.topics[0] !== SOURCE.topic0) throw new Error('unexpected log');
      return [parseInt(l.blockNumber, 16), '0x' + l.topics[1].slice(26), '0x' + l.topics[2].slice(26)];
    });
    writeFileSync(f, JSON.stringify({ from: b, to: e, rows }));
    process.stdout.write(`${b} ${rows.length}\n`);
    await sleep(350);
  }
}

// Bands: wide on purpose; a list is only published when it has at least MIN_SIZE addresses.
export const MIN_SIZE = 1000;
export const BANDS = [
  // Page texts name the contract by address only (no launchpad names on r0's pages).
  { id: 'launch-a-3plus', text: 'was named admin of 3 or more tokens launched through one token-launch contract on Base', test: (a) => a.n >= 3 },
  { id: 'launch-a-10plus', text: 'was named admin of 10 or more tokens launched through one token-launch contract on Base', test: (a) => a.n >= 10 },
  { id: 'launch-a-before-2026', text: 'was named admin of a token launched through one token-launch contract on Base before 2026', test: (a) => a.firstBlock < 40218127 }, // first block of 2026-01-01 UTC
];

function load(cache) {
  const files = readdirSync(cache).filter((f) => f.endsWith('.json'));
  const need = Math.ceil((SOURCE.fixedBlock - SOURCE.firstBlock + 1) / WINDOW);
  if (files.length !== need) throw new Error(`scan incomplete: ${files.length} of ${need} windows`);
  const by = new Map();
  for (const f of files) for (const [blk, , admin] of JSON.parse(readFileSync(join(cache, f))).rows) {
    const a = by.get(admin) || { n: 0, firstBlock: Infinity };
    a.n++; a.firstBlock = Math.min(a.firstBlock, blk);
    by.set(admin, a);
  }
  by.delete('0x0000000000000000000000000000000000000000');
  return by;
}

async function build(cache, out) {
  const { treeRoot, treeNodes } = await import('./track-tree.mjs');
  const by = load(cache);
  mkdirSync(out, { recursive: true });
  const index = [];
  for (const band of BANDS) {
    const addrs = [...by].filter(([, a]) => band.test(a)).map(([k]) => k).sort();
    const ok = addrs.length >= MIN_SIZE;
    const root = ok ? await treeRoot(addrs) : null;
    let sha256 = null, nodesSha256 = null;
    if (ok) {
      const nodes = await treeNodes(addrs);
      writeFileSync(join(out, `${band.id}.nodes`), nodes);
      nodesSha256 = createHash('sha256').update(nodes).digest('hex');
      const body = JSON.stringify({ v: 1, id: band.id, text: band.text, source: SOURCE, size: addrs.length, root, addresses: addrs });
      writeFileSync(join(out, `${band.id}.json`), body);
      sha256 = createHash('sha256').update(body).digest('hex');
    }
    index.push({ id: band.id, text: band.text, size: addrs.length, published: ok, root, sha256, nodesSha256 });
    console.log(band.id, addrs.length, ok ? root : `not published (under ${MIN_SIZE})`);
  }
  const idx = JSON.stringify({ v: 1, source: SOURCE, minSize: MIN_SIZE, lists: index }, null, 1);
  writeFileSync(join(out, 'index.json'), idx);
  console.log('index sha256', createHash('sha256').update(idx).digest('hex'), '(pin it in packages/app/src/lib/trackPins.ts)');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cmd = process.argv[2];
  const cache = arg('--cache', 'tools/.track-cache');
  if (cmd === 'scan') await scan(arg('--rpc', 'https://base.gateway.tenderly.co'), cache);
  else if (cmd === 'build') await build(cache, arg('--out', 'packages/app/public/track/lists'));
  else { console.error('usage: track-list.mjs scan|build [--rpc URL] [--cache DIR] [--out DIR]'); process.exit(2); }
}
