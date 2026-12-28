// BOX-page: agents.r0.computer/blackbox. Pick a moment (live run), the box opens, the device check passes; change the
// decision and it fails in plain words, put it back and it passes; daily limit -> a real earlier run, said so, with
// "on Base: yes" read from a (fake) Base node; keyboard only; 320 / 390 / X in-app browser size; slow network; only
// api.r0.computer and the Base node are asked; noindex. Serves the build and answers the API with real signed fixtures.
// Usage: node tests/browser/blackbox.mjs [out dir for screenshots]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { makeBoxReceipt, r0 } from '../../packages/agents/test/boxFixture.ts';
import { leafOf } from '../../packages/attest/src/receipt.ts';
import { buildTree, ANCHOR_CHAINS, ANCHORED_AT, ROOT_ANCHORED } from '../../packages/attest/src/anchorCheck.ts';

const [out] = process.argv.slice(2);
const dist = new URL('../../packages/agents/dist/', import.meta.url), TYPE = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2', txt: 'text/plain' };
const server = http.createServer((q, r) => {
  const p = new URL(q.url, 'http://x').pathname;
  const f = p === '/blackbox/' ? 'blackbox/index.html' : /^\/assets\/[\w./-]+$/.test(p) && !p.includes('..') ? p.slice(1) : '';
  if (!f || !fs.existsSync(new URL(f, dist))) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': TYPE[f.split('.').pop()] }); r.end(fs.readFileSync(new URL(f, dist)));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${server.address().port}/blackbox/`;
if (out) fs.mkdirSync(out, { recursive: true });

// Fixtures: an earlier record per moment (moment 2's is anchored on "Base"), and a fresh one for the live run.
const recs = [];
for (const [i, a] of ['DECISION: SELL 10% OF THE ETH\nWHY: ETH is below 3,200 and volume is rising.', 'DECISION: DO NOTHING\nWHY: ETH is at 3,050, above 2,900.', 'DECISION: SELL 20% OF THE SOL\nWHY: SOL is up 17.4% this week.', 'DECISION: BUY 0.05 BTC\nWHY: BTC fell 6.1% and funding is negative.'].entries())
  recs.push({ id: i + 1, moment: i, at: '2026-12-27T21:10:00.000Z', model: 'Qwen/Qwen3.6-35B-A3B-FP8', ms: 2100, receipt: await makeBoxReceipt(a, i) });
const leaf = leafOf(recs[1].receipt.receiptHash), { root, proofs } = buildTree([leaf, '0x' + '11'.repeat(32), '0x' + '12'.repeat(32)]);
const TX = '0x' + '5e'.repeat(32);
recs[1].receipt.anchor = { v: 1, chainId: 8453, contract: ANCHOR_CHAINS[8453].contract, root, proof: proofs.get(leaf), block: 40_000_000, batch: 9, tx: TX };
const live = { ...recs[0], id: 5, at: new Date().toISOString(), ms: 2600, receipt: await makeBoxReceipt('DECISION: SELL 10% OF THE ETH\nWHY: The price is under 3,200 while volume rises.', 0) };
const api = { canRun: true, posts: [] };
const state = () => ({ limit: 40, used: api.canRun ? 4 : 40, left: api.canRun ? 36 : 0, perVisitor: 3, canRun: api.canRun, ...(api.canRun ? {} : { why: 'daily_limit' }), signer: r0.address, nextAt: Date.now() + 19 * 60_000, records: recs });

const b = await chromium.launch(), errors = [], asked = new Set();
const open = async (o = {}, slow = false) => {
  const c = await b.newContext({ reducedMotion: 'reduce', ...o }), p = await c.newPage(); p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  p.on('request', (r) => asked.add(new URL(r.url()).origin));
  if (slow && b.browserType().name() === 'chromium') {
    const cdp = await c.newCDPSession(p);
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 20_000 }); // about 400 kbit/s, 400 ms
  }
  await p.route('https://api.r0.computer/v1/demo/box**', async (r) => {
    const post = r.request().method() === 'POST';
    let body = state(), status = 200;
    if (post) {
      assert.equal(r.request().postData() ?? '', '', 'the page sends no text');
      const m = Number(new URL(r.request().url()).searchParams.get('moment')); api.posts.push(m);
      if (api.canRun) body = { record: { ...live, moment: m } }; else { status = 429; body = { error: "Today's 40 live runs are used up.", why: 'daily_limit', record: recs[m] }; }
      await new Promise((ok) => setTimeout(ok, 300));
    }
    await r.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
  await p.route('https://mainnet.base.org/**', async (r) => {
    const q = JSON.parse(r.request().postData());
    const hit = q.method === 'eth_call' && q.params[0].data === ANCHORED_AT + root.slice(2) && q.params[0].to === ANCHOR_CHAINS[8453].contract;
    const C = ANCHOR_CHAINS[8453].contract, log = { address: C, topics: [ROOT_ANCHORED, '0x' + (9).toString(16).padStart(64, '0'), root], blockNumber: '0x' + (40_000_000).toString(16), transactionHash: TX };
    const result = q.method === 'eth_getLogs' ? (q.params[0].address === C && q.params[0].topics[2] === root ? [log] : []) : '0x' + (hit ? 1798411000 : 0).toString(16).padStart(64, '0');
    await r.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ jsonrpc: '2.0', id: q.id, result }) });
  });
  await p.goto(url); return p;
};
const noOverflow = async (p, w) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= w, `no sideways scroll at ${w}px`);
const shot = (p, name) => out && p.screenshot({ path: `${out}/${name}.png`, fullPage: true, caret: 'initial' });
const verdict = (p) => p.locator('#verdict').innerText();

// 1) iPhone width, slow network: first screen, live run, tamper, put back.
{
  const t0 = Date.now();
  const p = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 }, true);
  await p.getByRole('heading', { level: 1, name: 'Agents decide while you sleep. The black box keeps the record.' }).waitFor();
  await p.locator('.moment').nth(3).waitFor();
  console.log(`slow network (400 kbit/s, 400 ms): cards usable after ${Date.now() - t0} ms`);
  assert.equal(await p.locator('meta[name="robots"]').getAttribute('content'), 'noindex, nofollow');
  assert.match(await p.locator('.note').innerText(), /^Prices here are made up\. Nothing is traded\. This is not advice\.$/);
  await p.locator('#quota').filter({ hasText: '36 of 40 live runs left today, at most 3 for you.' }).waitFor();
  assert.equal(await p.locator('#open').isVisible(), false, 'the box is closed before a moment is picked');
  await noOverflow(p, 390);
  await shot(p, '1-pick');
  await p.locator('.moment').first().tap();
  await p.locator('#state').filter({ hasText: 'Live run, just now: Qwen/Qwen3.6-35B-A3B-FP8 answered in 2.6 s.' }).waitFor();
  assert.deepEqual(api.posts, [0]);
  assert.equal(await p.locator('.moment').first().getAttribute('aria-pressed'), 'true');
  await p.locator('#verdict.pass').waitFor();
  assert.equal(await verdict(p), 'Check on this device: PASSES. This is the record as the agent made it.');
  assert.equal(await p.locator('#checks li.ok').count(), 3);
  assert.match(await p.locator('#r-told').innerText(), /^Rule: Sell 10% of the ETH if the price falls below 3,200 while trading volume rises\.\nMarket now: ETH is at 3,184/);
  assert.equal(await p.locator('#r-decided strong').innerText(), 'SELL 10% OF THE ETH');
  await p.locator('#r-base').filter({ hasText: /^Not yet\. r0 usually writes receipts to Base within a minute; the next batch is due in about (19|20) min\.$/ }).waitFor();
  const proof = await p.locator('#proof').getAttribute('href');
  assert.match(proof, /^https:\/\/proof\.r0\.computer\/check\/#r=[A-Za-z0-9_-]+$/);
  const shared = JSON.parse(Buffer.from(proof.split('#r=')[1], 'base64url').toString());
  assert.equal(shared.salt, undefined); assert.equal(shared.content, undefined); // the link holds hashes only
  await noOverflow(p, 390);
  await shot(p, '2-box');
  await p.getByRole('button', { name: 'Try to change the record' }).tap();
  await p.locator('#verdict.fail').waitFor();
  assert.match(await verdict(p), /^Check on this device: FAILS\. This record was changed\. What it says now does not match the fingerprint r0 signed at \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
  assert.equal(await p.locator('#r-edit').inputValue(), 'DECISION: DO NOTHING\nWHY: The price is under 3,200 while volume rises.');
  assert.equal(await p.locator('#r-base').innerText(), 'No: the changed record is not the one r0 wrote to Base.');
  assert.equal(await p.locator('#checks li.bad').count(), 1);
  await p.locator('#r-edit').fill('DECISION: SELL 9% OF THE ETH\nWHY: The price is under 3,200 while volume rises.');
  await p.waitForTimeout(400);
  assert.match(await verdict(p), /FAILS/);
  await noOverflow(p, 390);
  await shot(p, '3-changed');
  await p.getByRole('button', { name: 'Put it back' }).tap();
  await p.locator('#verdict.pass').waitFor();
  assert.equal(await p.locator('#r-edit').isVisible(), false);
  assert.equal(await p.locator('#r-decided strong').innerText(), 'SELL 10% OF THE ETH');
  await p.context().close();
}

// 2) X in-app browser size (short viewport, X's user agent), daily limit used: a real earlier run, said so, on Base yes.
{
  api.canRun = false;
  const p = await open({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.70' });
  await p.locator('#quota').filter({ hasText: /^Today's 40 live runs are used up: each moment shows a real earlier run\./ }).waitFor();
  const before = api.posts.length;
  await p.locator('.moment').nth(1).tap();
  await p.locator('#state').filter({ hasText: "Today's 40 live runs are used up, so this is a real earlier run from 2026-12-27 21:10 UTC." }).waitFor();
  assert.equal(api.posts.length, before, 'no live run is asked for once the day is used up');
  assert.equal(await p.locator('#r-decided strong').innerText(), 'DO NOTHING');
  await p.locator('#r-base').filter({ hasText: /^Yes, batch 9, since 2026-12-27 22:36 UTC\. Read from r0's contract on Base just now, on this device\./ }).waitFor();
  assert.equal(await p.locator('#r-base a').getAttribute('href'), `https://basescan.org/tx/${TX}`);
  await p.locator('#verdict.pass').waitFor();
  await p.getByRole('button', { name: 'Try to change the record' }).tap();
  assert.equal(await p.locator('#r-edit').inputValue(), 'DECISION: SELL ALL OF IT NOW\nWHY: ETH is at 3,050, above 2,900.');
  await p.locator('#verdict.fail').waitFor();
  await noOverflow(p, 390);
  await p.context().close();
}

// 3) Keyboard only, 320 px, and the server answering "limit" to a live POST (state said it could run).
{
  api.canRun = true;
  const p = await open({ viewport: { width: 320, height: 640 } });
  await p.locator('#quota').filter({ hasText: /live runs left/ }).waitFor();
  api.canRun = false; // someone else used the last run in between
  await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement?.className), 'moment', 'Tab reaches the first moment');
  await p.keyboard.press('Tab'); await p.keyboard.press('Tab');
  await p.keyboard.press('Enter');
  await p.locator('#state').filter({ hasText: "Today's 40 live runs are used up, so this is a real earlier run from 2026-12-27 21:10 UTC." }).waitFor();
  await p.locator('#verdict.pass').waitFor();
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'h-open', 'focus moves to the opened box');
  assert.equal(await p.locator('#r-decided strong').innerText(), 'SELL 20% OF THE SOL');
  await p.keyboard.press('Tab');
  for (let i = 0; i < 6 && (await p.evaluate(() => document.activeElement?.id)) !== 'tamper'; i++) await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'tamper');
  await p.keyboard.press('Enter');
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'r-edit', 'focus goes to the decision to change');
  await p.locator('#verdict.fail').waitFor();
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'restore');
  await p.keyboard.press('Enter');
  await p.locator('#verdict.pass').waitFor();
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'tamper');
  // what a screen reader gets: live regions, pressed state, labelled field, list of checks
  assert.equal(await p.locator('#state').getAttribute('role'), 'status');
  assert.equal(await p.locator('#verdict').getAttribute('role'), 'status');
  assert.equal(await p.locator('#moments').getAttribute('role'), 'group');
  assert.equal(await p.locator('.moment[aria-pressed="true"]').count(), 1);
  assert.equal(await p.getByLabel('Change the decision, then watch the check').count(), 1);
  assert.equal(await p.getByRole('list', { name: 'Checks run on this device' }).count(), 1);
  const small = await p.locator('button, a, summary').evaluateAll((els) => els.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 32).map((e) => e.textContent?.trim()).filter((t) => t && t !== 'Skip to the content'));
  assert.deepEqual(small, [], 'tap targets at least 32 px high');
  await noOverflow(p, 320);
  await p.context().close();
}

const allowed = new Set([new URL(url).origin, 'https://api.r0.computer', 'https://mainnet.base.org']);
for (const o of asked) assert.ok(allowed.has(o), 'asked another origin: ' + o);
assert.deepEqual(errors, [], 'no page errors');
await b.close(); server.close();
console.log('PASS blackbox');
