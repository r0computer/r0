// X2: the receipt checker on proof.r0.computer (/check/ and the main page) with simulated nodes and list: a good receipt
// (file, paste, with its own proof), a changed one, a new one, wrong files, no list, no node. Phone and desktop.
// Usage: proofcheck.mjs <url> [out dir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTree, ANCHOR_CONTRACT, MAINNET_ANCHOR_CONTRACT, ROOT_ANCHORED, ANCHORED_AT } from '../../packages/attest/src/anchorCheck.ts';
import { contentHash, leafOf, newSalt, receiptHash } from '../../packages/attest/src/receipt.ts';
import { receiptLink } from '../../packages/attest/src/receiptLink.ts';
const [U = 'http://127.0.0.1:14190/', OUT = '/tmp/pf'] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const w = (n) => '0x' + n.toString(16).padStart(64, '0');
const make = (i, at) => {
  const salt = newSalt(), messages = [{ role: 'user', content: 'SECRET question ' + i }], answer = 'SECRET answer';
  const core = { v: 1, kind: 'r0-answer-receipt', provider: 'near-ai', model: 'Qwen/Qwen3.6-35B-A3B-FP8', measurement: 'aa', quoteHash: '', e2eeKey: '', verifiedAt: at, answeredAt: at, chatId: 'c' + i, contentHash: contentHash(salt, messages, answer), requestHash: '', responseHash: '', demo: false };
  return { format: 2, core, receiptHash: receiptHash(core), r0: {}, salt: Buffer.from(salt).toString('hex'), content: { messages, answer } };
};
const now = Date.now(), iso = (min) => new Date(now - min * 60_000).toISOString();
const batch = Array.from({ length: 9 }, (_, i) => make(i, iso(120))), leaves = batch.map((r) => leafOf(r.receiptHash)), { root, proofs } = buildTree(leaves);
const good = batch[4], fresh = make(99, iso(5)), time = Math.floor(now / 1000) - 3600;
// MAIN1: the receipts above are on the Base Sepolia list (history); `main` is a batch on Base mainnet.
const list = { v: 1, chainId: 84532, contract: ANCHOR_CONTRACT, upTo: now - 50 * 60_000, nextAt: now + 10 * 60_000, batches: [{ leaves, tx: w(5), block: 74670759, batch: 11 }] };
const mainBatch = Array.from({ length: 3 }, (_, i) => make(50 + i, iso(70))), mainLeaves = mainBatch.map((r) => leafOf(r.receiptHash)), mainRoot = buildTree(mainLeaves).root;
const mainList = { v: 1, chainId: 8453, contract: MAINNET_ANCHOR_CONTRACT, upTo: now - 50 * 60_000, nextAt: now + 10 * 60_000, batches: [{ leaves: mainLeaves, tx: w(6), block: 73520000, batch: 2 }] };
const SEPOLIA_HOSTS = ['sepolia.base.org', 'base-sepolia-rpc.publicnode.com', 'base-sepolia.gateway.tenderly.co'], MAIN_HOSTS = ['mainnet.base.org', 'base-rpc.publicnode.com', 'base.gateway.tenderly.co'];
const b = await chromium.launch();
async function run(width, height, path) {
  const ctx = await b.newContext({ viewport: { width, height } }), page = await ctx.newPage(), errors = [], sent = [], st = { list: true, nodes: true };
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|access control/i.test(m.text())) errors.push(m.text()); });
  page.on('request', (r) => sent.push(r.url() + ' ' + (r.postData() ?? '')));
  await page.route('**/batches.json', (r) => st.list ? r.fulfill({ contentType: 'application/json', body: JSON.stringify(list) }) : r.fulfill({ status: 503, body: '' }));
  await page.route('**/batches-8453.json', (r) => st.list ? r.fulfill({ contentType: 'application/json', body: JSON.stringify(mainList) }) : r.fulfill({ status: 503, body: '' }));
  await page.route((u) => u.origin !== new URL(U).origin, async (r) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (!st.nodes) return r.fulfill({ status: 429, headers: cors });
    const host = new URL(r.request().url()).hostname, onMain = MAIN_HOSTS.includes(host);
    if (!onMain && !SEPOLIA_HOSTS.includes(host)) return r.abort();
    // Each chain knows only its own contract and its own root.
    const [C, R, B, TX, BN] = onMain ? [MAINNET_ANCHOR_CONTRACT, mainRoot, 2, 6, 73520000] : [ANCHOR_CONTRACT, root, 11, 5, 74670759];
    const res = (x) => {
      if (x.method === 'eth_getBlockByNumber') return { number: '0x4735d00', timestamp: '0x' + Math.floor(now / 1000).toString(16) };
      if (x.method === 'eth_getLogs') return Number(x.params[0].fromBlock) === BN && x.params[0].topics[2] === R && x.params[0].address === C ? [{ address: C, topics: [ROOT_ANCHORED, w(B), R], data: w(9), blockNumber: w(BN), transactionHash: w(TX) }] : [];
      if (x.method === 'eth_call' && x.params[0].to !== C) return w(0);
      return x.params[0].data === ANCHORED_AT + R.slice(2) ? w(time) : w(0);
    };
    return r.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify(JSON.parse(r.request().postData()).map((x) => ({ jsonrpc: '2.0', id: x.id, result: res(x) }))) });
  });
  await page.goto(new URL(path, U).href);
  const result = page.locator('#check .result'), title = async (re) => { await page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#check .result')?.textContent ?? ''), re.source, { timeout: 15000 }); return result.innerText(); };
  const file = (x, name = 'r.json') => page.setInputFiles('#rc-file', { name, mimeType: 'application/json', buffer: Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)) });
  const paste = async (x) => { await page.fill('#rc-text', JSON.stringify(x)); await page.getByRole('button', { name: 'Check on Base' }).click(); };

  await file(good); assert.match(await title(/Anchored on Base Sepolia/), /in batch 11, block 74,670,759[\s\S]*test network[\s\S]*steps? from the receipt/); // 1 step when it is the odd leaf
  assert.match(await result.locator('a').getAttribute('href'), /^https:\/\/sepolia\.basescan\.org\/tx\/0x0/);
  await file(mainBatch[1]); assert.match(await title(/Anchored on Base in batch 2/), /block 73,520,000[\s\S]*stored on Base on/);
  assert.match(await result.locator('a').getAttribute('href'), /^https:\/\/basescan\.org\/tx\/0x0/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
  if (browserName === 'chromium') await page.screenshot({ path: `${OUT}/check-${width}.png`, fullPage: path !== '' });
  await paste({ ...good, core: { ...good.core, model: 'other' } }); assert.match(await title(/This file was changed/), /changed after r0 signed it[\s\S]*the chain was not read/); // NIGHT-4h
  await file({ ...good, content: { ...good.content, answer: 'x' } }); await title(/conversation in this file is not/);
  await paste(fresh); await title(/Not anchored yet \(next batch in about (9|10) min\)/);
  await file('{"a":'); await title(/not JSON/); await file({ kind: 'r0-chat-proof' }); await title(/whole chat/); await file([]); await title(/not an r0 receipt/);
  st.list = false;
  await file({ kind: 'r0-answer-proof', receipt: { ...good, anchor: { v: 1, chainId: 84532, contract: ANCHOR_CONTRACT, root, proof: proofs.get(leaves[4]), block: 74670759 } } }); await title(/Anchored on Base Sepolia in batch 11/); // proof in the file: no list needed
  await file(good); await title(/Could not be checked/); await file({ ...good, format: undefined }); await title(/Issued before proofs/);
  st.list = true; st.nodes = false; await file(good); await title(/Base Sepolia could not be read/); await file(mainBatch[0]); await title(/Base could not be read/);
  // NIGHT-1: a receipt link from the app is checked on load, without a file; a fresh one says to keep the link.
  if (path === 'check/') {
    st.nodes = true; st.list = true;
    const at = (x) => new URL('check/', U).href + receiptLink(x).slice(receiptLink(x).indexOf('#'));
    await page.goto(at(good)); assert.match(await title(/Anchored on Base Sepolia in batch 11/), /block 74,670,759/);
    assert.equal(await page.locator('#rc-name').innerText(), 'Receipt from the link');
    await page.goto(at(fresh)); assert.match(await title(/Not anchored yet/), /Keep this page or its link/);
    await page.goto(new URL('check/', U).href + '#r=ab$c'); await title(/Cannot read this link/);
    await page.goto(at(mainBatch[2])); await title(/Anchored on Base in batch 2/); // hash change on the same page
  }
  const all = sent.join('\n');
  for (const s of ['SECRET', leaves[4], good.receiptHash, good.salt, good.core.contentHash]) assert.ok(!all.includes(s.replace(/^0x/, '')), 'a request held ' + s.slice(0, 12));
  assert.deepEqual(errors, []); await ctx.close();
}
try { await Promise.all([run(390, 844, 'check/'), run(1280, 900, 'check/'), run(390, 844, '')]); console.log('proofcheck: ok', browserName); } finally { await b.close(); }
