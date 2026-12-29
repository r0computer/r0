// X2: the receipt checker on proof.r0.computer (/check/ and the main page) with simulated nodes and list: a good receipt
// (file, paste, with its own proof), a changed one, a new one, wrong files, no list, no node. Phone and desktop.
// Usage: proofcheck.mjs <url> [out dir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildTree, ANCHOR_CONTRACT, MAINNET_ANCHOR_CONTRACT, ROOT_ANCHORED, ANCHORED_AT } from '../../packages/attest/src/anchorCheck.ts';
import { contentHash, leafOf, newSalt, receiptHash } from '../../packages/attest/src/receipt.ts';
import { receiptLink } from '../../packages/attest/src/receiptLink.ts';
import { signRecord, recordLeaf } from '../../packages/attest/src/shieldRecord.ts';
import { ed25519 } from '@noble/curves/ed25519.js';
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
// PHALA-shield: a Shielded record (signed by a forwarder key) in the same Base batch, counted apart
const hex = (n) => n.toString(16).padStart(2, '0').repeat(32);
const rec = signRecord({ at: iso(70).slice(0, 19) + 'Z', host: 'openrouter.ai', model: 'acme/m1-20260101', rid: hex(1), q: hex(2), a: hex(3), compose: hex(4), tokens: { prompt: 10, completion: 5 } }, ed25519.utils.randomSecretKey());
const mainBatch = Array.from({ length: 3 }, (_, i) => make(50 + i, iso(70))), mainLeaves = [...mainBatch.map((r) => leafOf(r.receiptHash)), recordLeaf(rec)], mainRoot = buildTree(mainLeaves).root;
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
  const at = (x) => new URL('check/', U).href + receiptLink(x).slice(receiptLink(x).indexOf('#'));
  const result = page.locator('#check .result'), title = async (re) => { await page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#check .result')?.textContent ?? ''), re.source, { timeout: 15000 }); return result.innerText(); };
  const file = (x, name = 'r.json') => page.setInputFiles('#rc-file', { name, mimeType: 'application/json', buffer: Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)) });
  const paste = async (x) => { await page.fill('#rc-text', JSON.stringify(x)); await page.getByRole('button', { name: 'Check on Base' }).click(); };

  await file(good); assert.match(await title(/Anchored on Base Sepolia/), /in batch 11, block 74,670,759[\s\S]*test network[\s\S]*steps? from the receipt/); // 1 step when it is the odd leaf
  assert.match(await result.locator('a').getAttribute('href'), /^https:\/\/sepolia\.basescan\.org\/tx\/0x0/);
  await file(mainBatch[1]); assert.match(await title(/Anchored on Base in batch 2/), /block 73,520,000[\s\S]*stored on Base on/);
  assert.match(await result.locator('a').getAttribute('href'), /^https:\/\/basescan\.org\/tx\/0x0/);
  await file({ record: rec, salt: hex(9) }, 'r0-shielded-record-x.json'); const rt = await title(/^Shielded record/);
  assert.match(rt, /This text went to the provider and this answer came back, unchanged, at this time\.[\s\S]*does not prove which model wrote the answer[\s\S]*Signed by the forwarder\s*Yes[\s\S]*model as reported "acme\/m1-20260101"[\s\S]*On Base\s*Yes/);
  assert.equal(await result.getAttribute('class'), 'result ok');
  await paste({ record: { ...rec, model: 'acme/m1' }, salt: hex(9) }); const bt = await title(/This Shielded record does not check/);
  assert.match(bt, /This one failed a check, so it says nothing about this answer\./); assert.doesNotMatch(bt, /answer came back, unchanged, at this time/); // NIGHT-45d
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
  // NIGHT-1 / BOX-base: a receipt link is checked on load; the result comes first, the form waits closed below.
  if (path === 'check/') {
    st.nodes = true; st.list = true;
    await page.goto(at(good)); assert.match(await title(/This receipt is on Base/), /On Base\s*Yes: batch 11, 21? ?[\s\S]*Base Sepolia, a test network[\s\S]*Transaction on Basescan/);
    assert.equal(await page.locator('#check > :first-child').getAttribute('class'), 'result ok watch', 'the result comes first');
    assert.equal(await page.locator('#check details.another').evaluate((d) => d.open), false, 'the form waits closed');
    assert.equal(await page.locator('#rc-name').textContent(), 'Receipt from the link');
    await page.goto(new URL('check/', U).href + '#r=ab$c'); await title(/Cannot read this link/);
    assert.equal(await page.locator('#check details.another').evaluate((d) => d.open), true, 'a broken link opens the form');
    await page.goto(at(mainBatch[2])); await title(/This receipt is on Base[\s\S]*batch 2/); // hash change on the same page
    await page.goto(at({ ...good, core: { ...good.core, model: 'other' } })); await title(/This file was changed/);
    assert.equal(await page.locator('#check details.another').evaluate((d) => d.open), true);
  }
  const all = sent.join('\n');
  for (const s of ['SECRET', leaves[4], good.receiptHash, good.salt, good.core.contentHash, recordLeaf(rec), hex(9)]) assert.ok(!all.includes(s.replace(/^0x/, '')), 'a request held ' + s.slice(0, 12));
  assert.deepEqual(errors, []); await ctx.close();
}
// BOX-base: a fresh receipt from a link is watched: every 10 s while visible, at most 10 minutes, conditional requests,
// one announcement per change; it turns to "on Base" without a reload. Slow rounds, a node that is down, a hidden tab.
async function watchRun(width, height, ua) {
  const ctx = await b.newContext({ viewport: { width, height }, ...(ua ? { userAgent: ua } : {}) }), page = await ctx.newPage(), errors = [], sent = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|access control/i.test(m.text())) errors.push(m.text()); });
  page.on('request', (r) => sent.push(r.url() + ' ' + (r.postData() ?? '')));
  const wl = { v: 1, chainId: 8453, contract: MAINNET_ANCHOR_CONTRACT, upTo: now - 50 * 60_000, nextAt: now + 40_000, every: 60_000, batches: [...mainList.batches] };
  const st = { nodes: true, lists: 0, n304: 0, version: 1 };
  const roots = () => new Map(wl.batches.map((x, i) => [buildTree(x.leaves).root, { i, ...x }]));
  await page.route('**/batches-8453.json', (r) => {
    st.lists++; st.hdr = r.request().headers();
    const tag = `"v${st.version}"`;
    if (r.request().headers()['if-none-match'] === tag) { st.n304++; return r.fulfill({ status: 304, headers: { etag: tag } }); }
    return r.fulfill({ contentType: 'application/json', headers: { etag: tag }, body: JSON.stringify(wl) });
  });
  await page.route('**/batches.json', (r) => r.fulfill({ contentType: 'application/json', headers: { etag: '"s"' }, body: JSON.stringify(list) }));
  await page.route((u) => u.origin !== new URL(U).origin, async (r) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (!st.nodes) return r.fulfill({ status: 429, headers: cors });
    const res = (x) => {
      if (x.method === 'eth_getLogs') { const hit = roots().get(x.params[0].topics[2]); return hit && Number(x.params[0].fromBlock) === hit.block ? [{ address: MAINNET_ANCHOR_CONTRACT, topics: [ROOT_ANCHORED, w(hit.batch), x.params[0].topics[2]], data: w(1), blockNumber: w(hit.block), transactionHash: hit.tx }] : []; }
      if (x.method === 'eth_call') { const hit = roots().get('0x' + x.params[0].data.slice(10)); return x.params[0].to === MAINNET_ANCHOR_CONTRACT && hit ? w(Math.floor(now / 1000) - 30) : w(0); }
      return w(0);
    };
    return r.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify(JSON.parse(r.request().postData()).map((x) => ({ jsonrpc: '2.0', id: x.id, result: res(x) }))) });
  });
  await page.clock.install({ time: now });
  const said = [];
  await page.exposeFunction('r0said', (t) => said.push(t));
  await page.addInitScript(() => { addEventListener('DOMContentLoaded', () => { const s = document.getElementById('rc-say'); if (s) new MutationObserver(() => window.r0said(s.textContent)).observe(s, { childList: true, characterData: true, subtree: true }); }); });
  const at = (x) => new URL('check/', U).href + receiptLink(x).slice(receiptLink(x).indexOf('#'));
  const res = page.locator('#check .result');
  const until = (re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#check .result')?.textContent ?? ''), re.source, { timeout: 15000 });
  const fresh2 = make(77, iso(0.3));
  await page.goto(at(fresh2));
  await until(/Going on Base in about a minute/);
  const t0 = await res.innerText();
  assert.match(t0, /Made\s*\d+ \w{3} 2026, \d\d:\d\d UTC, Qwen\/Qwen3\.6-35B-A3B-FP8/);
  assert.match(t0, /Unchanged since then\s*Yes: your device computed its fingerprint again\./);
  assert.match(t0, /On Base\s*Not yet: the next round is at about \d\d:\d\d UTC\./);
  assert.match(t0, /Leave this page open\./);
  assert.equal(await page.locator('#check .result').getAttribute('role'), null, 'the rows are not a live region');
  if (browserName === 'chromium') await page.screenshot({ path: `${OUT}/watch-waiting-${width}.png`, fullPage: true });
  const lists0 = st.lists;
  await page.clock.runFor(10_500); await page.waitForTimeout(200);
  assert.ok(st.lists > lists0, 'looks again after 10 s');
  // (the 304 itself: routed answers skip the browser cache, so it is checked against nginx and the gateway instead)
  // the batch goes out: the next look turns the rows to yes, without a reload
  wl.batches.push({ leaves: [leafOf(fresh2.receiptHash)], tx: w(0xabc), block: 73600000, batch: 160 }); wl.upTo = now; st.version++;
  await page.clock.runFor(10_500);
  await until(/This receipt is on Base/);
  const t1 = await res.innerText();
  assert.match(t1, /On Base\s*Yes: batch 160, \d+ \w{3} 2026, \d\d:\d\d UTC\.\s*Transaction on Basescan/);
  assert.match(await res.locator('a').getAttribute('href'), /^https:\/\/basescan\.org\/tx\/0x0+abc$/);
  assert.equal(await page.locator('#check > :first-child').getAttribute('class'), 'result ok watch');
  if (browserName === 'chromium') await page.screenshot({ path: `${OUT}/watch-onbase-${width}.png`, fullPage: true });
  assert.deepEqual(said, ['Going on Base in about a minute. Leave this page open.', 'This receipt is on Base.'], 'announced once per change');
  const after = st.lists; await page.clock.runFor(60_000); assert.equal(st.lists, after, 'no more looks once it is on Base');
  // NIGHT-47a: opened from a link, the intro speaks of the link, and a note says the link holds no conversation and what r0 is
  assert.match(await page.locator('#rc-about').innerText(), /^This link holds a receipt from the r0 app\./);
  assert.match(await page.locator('#check .link-note').innerText(), /fingerprints only, not the question or the answer[\s\S]*use Share on the answer in the r0 app[\s\S]*New to r0\?[\s\S]*Open the app$/);
  // keyboard: Tab reaches the transaction link, then "Open the app", then "Check another receipt", which opens with Enter
  await page.locator('#check .result a').focus(); await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('href')), 'https://app.r0.computer');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Check another receipt');
  await page.keyboard.press('Enter'); assert.equal(await page.locator('#check details.another').evaluate((d) => d.open), true);
  // slow rounds: every 10 minutes, then every hour
  const pnow = () => page.evaluate(() => Date.now()); // the page's (fake) clock has moved on
  wl.every = 600_000; wl.nextAt = (await pnow()) + 8 * 60_000 + 1000; st.version++;
  await page.goto(at(make(78, iso(0.2)))); await until(/Going on Base in about (8|9) min/);
  wl.every = 3600_000; wl.nextAt = (await pnow()) - 5 * 60_000; st.version++;
  await page.goto(at(make(79, iso(0.2)))); await until(/Going on Base in about (55|56) min/);
  // a node that is down while the batch is out: "could not tell", looking again; back up: yes
  wl.every = 60_000; wl.nextAt = (await pnow()) + 30_000; st.version++;
  const fresh3 = make(80, iso(0.2));
  await page.goto(at(fresh3)); await until(/Going on Base in about a minute/);
  st.nodes = false; wl.batches.push({ leaves: [leafOf(fresh3.receiptHash)], tx: w(0xabd), block: 73600100, batch: 161 }); st.version++;
  await page.clock.runFor(10_500); await until(/Could not tell just now: Base could not be read/);
  assert.match(await res.innerText(), /Looking again/);
  st.nodes = true; await page.clock.runFor(10_500); await until(/This receipt is on Base[\s\S]*batch 161/);
  // a hidden tab does not look; it looks again when it is shown
  const fresh4 = make(81, iso(0.2));
  await page.goto(at(fresh4)); await until(/Going on Base/);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  const hid = st.lists; await page.clock.runFor(60_000); await page.waitForTimeout(200);
  assert.equal(st.lists, hid, 'no looks while hidden');
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(300); assert.ok(st.lists > hid, 'looks again when shown');
  // ten minutes of looking, then it stops and says to open the link again later
  for (let i = 0; i < 64; i++) { await page.clock.runFor(10_100); await page.waitForTimeout(30); } // each look waits for its answer
  await until(/Still not on Base after 10 minutes of looking\. Open the link again later/);
  const end = st.lists; await page.clock.runFor(5 * 60_000); assert.equal(st.lists, end, 'stopped after 10 minutes');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
  // r0's side (this site) never learns which receipt is watched; a public node sees the root it is asked for, and a
  // batch of one receipt has that receipt's leaf as its root (said in docs/security.md T46c)
  const all = sent.filter((x) => x.startsWith(new URL(U).origin)).map((x) => x.replace(/#.*$/, '')).join('\n');
  for (const r of [fresh2, fresh3, fresh4]) for (const x of [r.receiptHash, leafOf(r.receiptHash), r.salt]) assert.ok(!all.includes(x.replace(/^0x/, '')), 'a request held part of the receipt');
  assert.deepEqual(errors, []); await ctx.close();
}
const X_APP = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.80';
try { await Promise.all([run(390, 844, 'check/'), run(1280, 900, 'check/'), run(390, 844, ''), watchRun(390, 844), watchRun(1280, 900), watchRun(390, 664, X_APP)]); console.log('proofcheck: ok', browserName); } finally { await b.close(); }
