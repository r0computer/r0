// X1: the Proof Explorer with simulated public nodes (no live chain): totals, failover, a batch that lands while the page
// is open, picking a batch (tap, Older/Newer, arrow keys), replay, a second visit, nodes that fail, reduced motion.
// PROOF-tree: the round tree at phone and desktop widths, 200% text, and a full day of 1,440 batches.
// Usage: proof.mjs <url> [out dir] [base|sepolia]   (MAIN1: base = the default page, sepolia = the history at ?net=sepolia)
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [U0 = 'http://127.0.0.1:14190/', OUT = '/tmp/pf', NET = 'base'] = process.argv.slice(2);
fs.mkdirSync(OUT, { recursive: true });
const N = {
  base: { A: '0x9a9ca74d4927d2b8636e1faaf253b30f5fe58a55', DEPLOY: 73516344, hosts: ['mainnet.base.org', 'base-rpc.publicnode.com', 'base.gateway.tenderly.co'], explorer: /^https:\/\/basescan\.org\/tx\/0x/, other: '/?net=sepolia', switch: /Earlier batches stay on Base Sepolia/, splitNone: /^These totals include r0's own test requests\. From 24 December 2026 each new batch counts them apart; older batches keep one total\.$/ },
  sepolia: { A: '0x0f1a3f0e73a25529cb7dc5c2f5b3e7ba96702023', DEPLOY: 74406676, hosts: ['sepolia.base.org', 'base-sepolia-rpc.publicnode.com', 'base-sepolia.gateway.tenderly.co'], explorer: /^https:\/\/sepolia\.basescan\.org\/tx\/0x/, other: '/', switch: /history on Base Sepolia, a test network/, splitNone: /^These totals include r0's own test requests; these older batches were not split\.$/ },
}[NET];
const U = NET === 'sepolia' ? new URL('?net=sepolia', U0).href : U0, UO = new URL(U0).origin;
const { A, DEPLOY } = N, T = '0xe3a84efc575d00cb7416d7846cd945a021d9ea50abadeebe3ca430471eaf5694';
const w = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const root = (i) => '0x' + (0xa1b2c3d4 + i * 7777).toString(16).repeat(8);

function chain() {
  const c = { block: DEPLOY + 300_000, t0: Math.floor(Date.now() / 1000), batches: [], down: new Set(), hide: false, seen: [] };
  c.time = (b) => c.t0 - Math.round((DEPLOY + 300_000 - b) / 5);
  c.add = (back, n) => c.batches.push({ i: c.batches.length, block: c.block - back, n });
  for (const [b, n] of [[290_000, 3], [289_990, 1], [120_000, 40], [60_000, 0], [9_000, 5], [900, 2]]) c.add(b, n);
  c.answer = (m, p) => {
    if (m === 'eth_getBlockByNumber') return { number: '0x' + c.block.toString(16), timestamp: '0x' + c.time(c.block).toString(16) };
    if (m === 'eth_call') {
      const d = p[0].data;
      if (d === '0xcfdf677e') return w(c.batches.length);
      if (d === '0x06661abd') return w(0);
      if (d.startsWith('0x82ad56cb')) { // ANCHOR-1min (9): Multicall3 aggregate3 of anchoredAt calls
        c.multi = (c.multi ?? 0) + 1;
        const n = Number(BigInt('0x' + d.slice(74, 138))), base = 138 + n * 64;
        const times = Array.from({ length: n }, (_, i) => { const r = '0x' + d.slice(base + i * 384 + 256 + 8, base + i * 384 + 256 + 72); const b = c.batches.find((x) => root(x.i) === r); return b ? c.time(b.block) : 0; });
        return '0x' + w(32).slice(2) + w(n).slice(2) + times.map((_, i) => w(n * 32 + i * 128).slice(2)).join('') + times.map((t) => w(1).slice(2) + w(64).slice(2) + w(32).slice(2) + w(t).slice(2)).join('');
      }
      const b = c.batches.find((x) => root(x.i) === '0x' + d.slice(10)); return w(b ? c.time(b.block) : 0);
    }
    const [lo, hi] = [Number(p[0].fromBlock), Number(p[0].toBlock)];
    return c.batches.filter((b) => b.block >= lo && b.block <= hi && !(c.hide && b.i === 0)).map((b) => ({ address: A, topics: [T, w(b.i), root(b.i)], data: w(b.n), blockNumber: '0x' + b.block.toString(16), transactionHash: w(900 + b.i) }));
  };
  return c;
}
async function open(b, c, o = {}) {
  const ctx = o.ctx ?? await b.newContext({ viewport: { width: 390, height: 844 }, ...o });
  const page = await ctx.newPage(), errors = [], other = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|access control/i.test(m.text())) errors.push(m.text()); });
  await page.route((u) => u.origin !== UO, async (r) => {
    const h = new URL(r.request().url()).hostname;
    if (!N.hosts.includes(h)) { other.push(h); return r.abort(); }
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (c.down.has(h)) return r.fulfill({ status: 429, headers: cors, body: 'busy' });
    const q = JSON.parse(r.request().postData()); c.seen.push([h, q.length, q[0].method]);
    return r.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify(q.map((x) => ({ jsonrpc: '2.0', id: x.id, result: c.answer(x.method, x.params) }))) });
  });
  // U-count: r0's batch list (same origin) says how many receipts per batch are own tests; no list: no split
  // X402-notary: and how many leaves are notary entries (never receipts)
  await page.route((u) => u.origin === UO && /\/batches(-8453)?\.json$/.test(u.pathname), (r) => c.own || c.notary || c.mail
    ? r.fulfill({ contentType: 'application/json', body: JSON.stringify({ v: 1, upTo: 0, nextAt: 0, batches: [...new Set([...Object.keys(c.own ?? {}), ...Object.keys(c.notary ?? {}), ...Object.keys(c.mail ?? {})])].map((i) => ({ leaves: [], tx: w(900 + Number(i)), ...(c.own?.[i] !== undefined ? { own: c.own[i] } : {}), ...(c.notary?.[i] ? { notary: c.notary[i] } : {}), ...(c.mail?.[i] ? { mail: c.mail[i] } : {}) })) }) })
    : r.fulfill({ status: 404, body: '' }));
  await page.clock.install(); // the page's minute can be skipped
  await page.goto(U);
  return { ctx, page, errors, other };
}
const text = (p, s) => p.textContent(s).then((x) => x.trim());
const svg = (p, k) => p.locator('#roots svg').getAttribute(`data-${k}`);
/** PROOF-tree: pick a batch with the arrow keys on the drawing */
const pickKeys = async (p, id) => { await p.locator('#roots svg').focus(); for (let i = 0; i < 80 && await svg(p, 'picked') !== String(id); i++) await p.keyboard.press(Number(await svg(p, 'picked')) > id ? 'ArrowLeft' : 'ArrowRight'); assert.equal(await svg(p, 'picked'), String(id)); };
/** a tap on the drawing at an angle (0 = top, clockwise) and a share of its radius */
const tapAt = async (p, a, k = .8) => { await p.locator('#roots svg').scrollIntoViewIfNeeded(); await p.evaluate(() => document.querySelector('#roots svg').scrollIntoView({ block: 'center' })); const r = await p.locator('#roots svg').boundingBox(); await p.mouse.click(r.x + r.width / 2 + Math.sin(a) * k * r.width / 2, r.y + r.height / 2 - Math.cos(a) * k * r.height / 2); };
// ANCHOR-1min (9): batches by UTC day, newest first; only the newest day starts open
const openDays = async (p) => {
  const closed = p.locator('#batches details.day:not([open]) > summary');
  for (let i = 0; i < 40 && await closed.count(); i++) await closed.first().click();
  await p.waitForFunction(() => [...document.querySelectorAll('#batches details.day')].every((d) => d.querySelector('.row, p')), null, { timeout: 5000 });
};
const status = (p, re) => p.waitForFunction((r) => new RegExp(r).test(document.querySelector('#status').textContent), re.source, { timeout: 15000 });
const b = await chromium.launch();
try {
  { // totals, a new batch, click, replay, second visit
    const c = chain(), { ctx, page, errors, other } = await open(b, c);
    await status(page, /^Complete/);
    assert.equal(await text(page, '#s-batches'), '5'); assert.equal(await text(page, '#s-receipts'), '51');
    assert.match(await text(page, '#s-split'), N.splitNone);
    const days = await page.locator('#batches details.day').count();
    assert.ok(days >= 1); assert.equal(await page.locator('#batches details.day[open]').count(), 1);
    assert.ok(await page.locator('#batches details.day').first().evaluate((d) => d.open), 'the newest day is the open one');
    const sums = await page.locator('#batches details.day > summary').allInnerTexts();
    assert.match(sums[0], /^\w{3},? \d{1,2} \w+ \d{4}: \d+ batch(es)?, \d+ receipts?$/);
    await openDays(page);
    assert.equal(await page.locator('#batches .row').count(), 5); // the key log head is not a batch of receipts
    const order = await page.locator('#batches .row b').allInnerTexts();
    assert.deepEqual(order, [...order].sort((x, y) => Number(y.split(' ')[1]) - Number(x.split(' ')[1])), 'newest first');
    assert.equal(await svg(page, 'batches'), '5'); assert.equal(await svg(page, 'receipts'), '51'); // the key log head is not drawn
    assert.equal(await page.locator('#roots svg').getAttribute('aria-label'), '5 receipt batches with 51 receipts in the last 24 hours');
    assert.equal(await page.locator('#roots .count').textContent(), '51');
    assert.equal(await page.locator('#roots .count').evaluate((e) => getComputedStyle(e).fontSize + ' ' + getComputedStyle(e).fontWeight), '30px 500');
    assert.match(await text(page, '#picked h3'), /Batch 5/);
    assert.equal(await page.locator('#roots .hl.new').getAttribute('data-id'), '5'); assert.equal(await page.locator('#roots .hl').count(), 1);
    assert.equal(await page.locator('#roots .words .now').count(), 1);
    assert.ok(await page.locator('#newer').isDisabled()); assert.ok(!(await page.locator('#older').isDisabled()));
    c.block += 300; c.add(10, 7);
    await page.clock.runFor(66_000);
    await page.waitForSelector('#roots .hl.new.grow[data-id="6"]', { timeout: 10000 });
    assert.equal(await svg(page, 'batches'), '6');
    assert.equal(await text(page, '#s-receipts'), '58'); assert.match(await text(page, '#picked h3'), /Batch 6/);
    await page.clock.runFor(2000); // the move and the growth end
    if (browserName === 'chromium') await page.locator('.tree-wrap').screenshot({ path: `${OUT}/proof-390-${NET}-tree.png` });
    await pickKeys(page, 2);
    assert.match(await text(page, '#picked'), /Batch 2.*Receipts40/s);
    assert.ok(await page.locator('#roots svg').evaluate((e) => e.classList.contains('dim')), 'the rest goes quiet');
    assert.equal(await page.locator('#roots .hl.pick').getAttribute('data-id'), '2');
    await page.click('#newer'); assert.match(await text(page, '#picked h3'), /Batch 4/);
    await page.click('#older'); assert.match(await text(page, '#picked h3'), /Batch 2/);
    for (const id of ['older', 'newer']) assert.ok((await page.locator('#' + id).boundingBox()).height >= 44);
    await tapAt(page, .3); assert.match(await text(page, '#picked h3'), /Batch 0/, 'a tap near the top right picks the oldest');
    assert.ok(await page.locator('#older').isDisabled());
    await page.keyboard.press('End'); assert.match(await text(page, '#picked h3'), /Batch 6/);
    await tapAt(page, 2 * Math.PI - .5, .2); assert.match(await text(page, '#picked h3'), /Batch 6/, 'a tap near now picks the newest');
    await pickKeys(page, 2);
    assert.match(await page.locator('#picked a').getAttribute('href'), N.explorer);
    assert.match(await text(page, '#net-switch'), N.switch); assert.equal(await page.locator('#net-switch a').getAttribute('href'), N.other);
    assert.match(await page.locator('#contracts').innerText(), new RegExp(A));
    c.block += 300; await page.clock.runFor(66_000);
    assert.match(await text(page, '#picked h3'), /Batch 2/, 'a refresh keeps the chosen batch');
    await page.click('#replay'); assert.equal(await text(page, '#replay'), 'Stop');
    await page.clock.runFor(1500);
    assert.ok(await page.locator('#roots svg.playing').count()); assert.equal(await page.locator('#roots .hand').getAttribute('visibility'), 'visible');
    if (browserName === 'chromium') await page.locator('#roots').screenshot({ path: `${OUT}/proof-390-${NET}-replay.png` });
    await page.clock.runFor(9000);
    assert.equal(await page.locator('#roots svg.playing').count(), 0); assert.equal(await text(page, '#replay'), 'Replay 24 h');
    assert.equal(await page.locator('#roots .body').getAttribute('clip-path'), null);
    await page.click('#replay'); await page.clock.runFor(1000); await page.click('#replay'); // stop
    assert.equal(await page.locator('#roots svg.playing').count(), 0); assert.equal(await text(page, '#replay'), 'Replay 24 h');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
    if (browserName === 'chromium') await page.screenshot({ path: `${OUT}/proof-390-${NET}.png`, fullPage: true });
    c.seen.length = 0; await page.close();
    const again = await open(b, c, { ctx }); await status(again.page, /^Complete/);
    assert.equal(await text(again.page, '#s-receipts'), '58');
    assert.equal(c.seen.filter((x) => x[2] === 'eth_getLogs').reduce((a, x) => a + x[1], 0), 1, 'a second visit asks only for new blocks');
    assert.deepEqual([errors, other, again.errors, again.other], [[], [], [], []]); await ctx.close();
  }
  { // one node down: the others are used; then all down: the numbers stay, the page says so
    const c = chain(); c.down.add(N.hosts[0]).add(N.hosts[1]);
    const { ctx, page, errors } = await open(b, c); await status(page, /^Complete/);
    assert.equal(await text(page, '#s-receipts'), '51'); assert.match(await text(page, '#nodes'), /tenderly/);
    c.down.add(N.hosts[2]);
    await page.clock.runFor(70_000); await status(page, /last refresh failed/);
    assert.equal(await text(page, '#s-receipts'), '51'); assert.equal(await text(page, '#live-text'), 'No connection');
    c.down.clear(); await page.clock.runFor(66_000); await status(page, /^Complete/); assert.equal(await text(page, '#live-text'), 'Live');
    assert.deepEqual(errors, []); await ctx.close();
  }
  { // a node that leaves out a batch: no total is shown; and less motion
    const c = chain(); c.hide = true;
    const { ctx, page } = await open(b, c, { reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } });
    await status(page, /Found 5 of the 6/); assert.equal(await text(page, '#s-receipts'), '…');
    await page.click('#replay'); assert.equal(await page.locator('#roots .hand').getAttribute('visibility'), 'hidden', 'no hand with reduced motion');
    assert.ok(await page.locator('#roots svg.playing').count()); await page.clock.runFor(4000); assert.equal(await page.locator('#roots svg.playing').count(), 0);
    await ctx.close();
  }
  { // X1-empty: no receipt batch in the last 24 h: the line widens to 3 days, then 7, and says so; the legend explains the square
    const c = chain(); c.block += 1_000_000; c.add(10, 0); // every batch about 2.3 to 3 days old, one key log head just now
    const { ctx, page, errors } = await open(b, c); await status(page, /^Complete/);
    assert.equal(await text(page, '#h-roots'), 'The last 3 days');
    assert.match(await text(page, '#span-note'), /No receipt batch in the last 24 hours, so the line shows the last 3 days/);
    assert.equal(await svg(page, 'batches'), '5');
    assert.deepEqual((await page.locator('#roots .words text').allTextContents()).filter((x) => x === '3d' || x === 'now'), ['now', '3d'], 'the circle is named in days');
    assert.equal(await text(page, '#replay'), 'Replay 3 days');
    assert.match(await page.locator('.legend').innerText(), /The inner ring is the chain[\s\S]*A branch is an hour[\s\S]*A dot is a batch[\s\S]*one tip per receipt/);
    assert.match(await page.locator('details.note').textContent(), /stored by the same contract; they are not receipts and are not drawn/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
    if (browserName === 'chromium') { await page.waitForTimeout(2500); await page.screenshot({ path: `${OUT}/proof-390-${NET}-3days.png`, fullPage: true }); }
    c.block += 2_100_000; c.add(10, 0); await page.clock.runFor(66_000); // now nothing in 7 days either
    await page.waitForFunction(() => document.querySelector('#h-roots').textContent === 'The last 7 days', null, { timeout: 15000 });
    assert.match(await text(page, '#span-note'), /^No receipt batch in the last 7 days\./);
    assert.equal(await svg(page, 'batches'), '0'); assert.match(await page.locator('#roots svg').textContent(), /No receipt batch in the last 7 days/);
    assert.equal(await text(page, '#s-batches'), '5', 'the totals still count every batch');
    c.block += 300; c.add(10, 4); await page.clock.runFor(66_000); // a new batch: back to 24 h, note gone
    await page.waitForFunction(() => document.querySelector('#h-roots').textContent === 'The last 24 hours', null, { timeout: 15000 });
    assert.ok(await page.locator('#span-note').isHidden()); assert.equal(await svg(page, 'batches'), '1');
    assert.equal(await text(page, '#replay'), 'Replay 24 h');
    assert.deepEqual(errors, []); await ctx.close();
  }
  { // U-count: batches 4 and 5 carry r0's count of its own tests (2 of 5, 1 of 2); older ones keep one total
    const c = chain(); c.own = { 4: 2, 5: 1, 2: 99 }; // 99 of 40 does not fit: shown as not split
    const { ctx, page, errors } = await open(b, c); await status(page, /^Complete/);
    await page.waitForFunction(() => /Batches since/.test(document.querySelector('#s-split').textContent), null, { timeout: 15000 });
    assert.equal(await text(page, '#s-receipts'), '51', 'the total is unchanged');
    assert.equal(await text(page, '#s-split'), "These totals include r0's own test requests. Batches since 24 December 2026: 3 own tests and 4 other requests; older batches keep one total.");
    await openDays(page);
    assert.match(await page.locator('#batches').innerText(), /Batch 5\s+2 receipts, 1 own test/);
    assert.match(await page.locator('#batches').innerText(), /Batch 2\s+40 receipts\s/);
    assert.match(await text(page, '#picked'), /Own tests1, other requests 1/);
    await pickKeys(page, 2);
    assert.match(await text(page, '#picked'), /Own testsnot counted apart/);
    if (browserName === 'chromium') await page.screenshot({ path: `${OUT}/proof-390-${NET}-owntests.png`, fullPage: true });
    assert.deepEqual(errors, []); await ctx.close();
  }
  { // X402-notary: batch 3 holds only notary entries (0 on the chain: not a key log head), batch 5 one beside 2 receipts
    const c = chain(); c.notary = { 3: 2, 5: 1 };
    const { ctx, page, errors } = await open(b, c); await status(page, /^Complete/);
    await page.waitForFunction(() => document.querySelector('#s-notary').textContent === '3', null, { timeout: 15000 });
    assert.equal(await text(page, '#s-receipts'), '51', 'notary entries never add to receipts');
    assert.equal(await text(page, '#s-batches'), '5', 'a notary-only batch is not a receipt batch');
    await openDays(page);
    assert.match(await page.locator('#batches').innerText(), /Batch 5\s+2 receipts, 1 notary entry/);
    assert.match(await text(page, '#picked'), /Notary entries1 \(hashes of other people's work/);
    assert.match(await text(page, '#status'), /\(0 of them key log heads, 1 with notary entries only\)/);
    if (browserName === 'chromium') await page.screenshot({ path: `${OUT}/proof-390-${NET}-notary.png`, fullPage: true, caret: 'initial' });
    assert.deepEqual(errors, []); await ctx.close();
  }
  { // MAIL-batch: batch 3 holds only r0 mail entries (0 on the chain: not a key log head), batch 5 two beside 2 receipts
    const c = chain(); c.mail = { 3: 4, 5: 2 };
    const { ctx, page, errors } = await open(b, c); await status(page, /^Complete/);
    await page.waitForFunction(() => /1 with r0 mail entries only/.test(document.querySelector('#status').textContent), null, { timeout: 15000 });
    assert.equal(await text(page, '#s-receipts'), '51', 'mail entries never add to receipts');
    assert.equal(await text(page, '#s-batches'), '5', 'a mail-only batch is not a receipt batch');
    await openDays(page);
    assert.match(await page.locator('#batches').innerText(), /Batch 5\s+2 receipts, 2 r0 mail entries/);
    assert.match(await text(page, '#picked'), /r0 mail entries2 \(heads of the r0 mail name book/);
    assert.match(await text(page, '#status'), /\(0 of them key log heads, 1 with r0 mail entries only\)/);
    if (browserName === 'chromium') await page.screenshot({ path: `${OUT}/proof-390-${NET}-mail.png`, fullPage: true, caret: 'initial' });
    assert.deepEqual(errors, []); await ctx.close();
  }
  console.log('proof: ok', browserName, NET);
  { // ANCHOR-1min (9): hundreds of batches a day stay quick and readable: by day, newest first, 50 rows at a time
    const c = chain(), HEAD = DEPLOY + 900_000;
    c.block = HEAD; c.time = (x) => c.t0 - Math.round((HEAD - x) / 5); c.batches = [];
    for (let i = 0; i < 700; i++) c.add(10 + i * 1200, 1 + (i % 3));
    const t0 = Date.now();
    const { ctx, page, errors } = await open(b, c);
    await status(page, /^Complete/);
    const took = Date.now() - t0;
    assert.equal(await text(page, '#s-batches'), '700');
    assert.ok(c.multi >= 1 && c.multi <= 6, `confirmed in a few calls (${c.multi})`);
    const days = await page.locator('#batches details.day').count();
    assert.ok(days >= 2 && days <= 4, `${days} days`);
    const firstN = Number((await page.locator('#batches details.day > summary').first().innerText()).match(/: (\d+) batch/)[1]);
    assert.equal(await page.locator('#batches .row').count(), Math.min(50, firstN), 'only the open day draws rows, 50 at a time');
    // a full day (360 batches): open it with the keyboard, 50 rows, then more
    const full = page.locator('#batches details.day').nth(1);
    await full.locator('summary').focus(); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#batches details.day')[1].querySelectorAll('.row').length === 50, null, { timeout: 5000 });
    const more = full.locator('button.more');
    assert.match(await more.innerText(), /^Show 200 more of 310$/);
    await more.focus(); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#batches details.day')[1].querySelectorAll('.row').length === 250, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.row') === document.querySelectorAll('#batches details.day')[1].querySelectorAll('.row')[50]), true, 'focus moves on to the first new row');
    if (browserName === 'chromium') await page.screenshot({ path: `${OUT}/proof-390-${NET}-days.png`, fullPage: false });
    console.log(`700 batches: complete in ${took} ms, ${c.multi} multicalls, ${days} days`);
    assert.deepEqual(errors, []); await ctx.close();
  }
  { // PROOF-tree: a full day (a batch every minute) on phones 360/390/430 and desktop 1080/1440, also at 200% text
    const c = chain(), HEAD = DEPLOY + 900_000;
    c.block = HEAD; c.time = (x) => c.t0 - Math.round((HEAD - x) / 5); c.batches = [];
    for (let i = 1440; i >= 1; i--) c.add(30 + i * 300 - 300, 1 + (i % 4 === 0 ? 6 : i % 3));
    for (const [width, height, big] of [[360, 760], [390, 844], [430, 932], [1080, 900], [1440, 960], ...(browserName === 'chromium' ? [[390, 844, true]] : [])]) { // 200% text: Chromium only (CDP)
      const ctx = await b.newContext({ viewport: { width, height } });
      if (big) ctx.on('page', async (p) => { const s = await ctx.newCDPSession(p); await s.send('Page.enable'); await s.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } }); });
      const { page, errors } = await open(b, c, { ctx });
      await status(page, /^Complete/);
      await page.waitForFunction(() => document.querySelector('#roots svg')?.dataset.batches === '1440', null, { timeout: 15000 });
      const g = await page.evaluate(() => {
        const sv = document.querySelector('#roots svg'), r = sv.getBoundingClientRect(), box = document.querySelector('.picked').getBoundingClientRect();
        return { w: r.width, h: r.height, top: r.top, left: r.left, bottom: r.bottom, boxLeft: box.left, boxMid: box.top + box.height / 2, mid: r.top + r.height / 2, col: document.querySelector('.tree-wrap').getBoundingClientRect().width,
          paths: sv.querySelectorAll('path').length, dots: sv.querySelector('.q-dot').getAttribute('d'), merkle: Number(sv.querySelector('.q-merkle').getAttribute('stroke-width')),
          over: document.documentElement.scrollWidth - innerWidth, under: box.top - r.bottom,
          words: [...sv.querySelectorAll('.words text')].map((t) => t.getBoundingClientRect()).map((q) => [q.left, q.right]) };
      });
      assert.ok(Math.abs(g.w - g.h) < 1, `square (${g.w}x${g.h})`); assert.ok(g.w <= 600.5, 'at most 600 px');
      assert.equal(g.over, 0, `no sideways scrolling at ${width}`);
      for (const [l, r] of g.words) assert.ok(l >= 0 && r <= width, `time words inside the screen at ${width}`);
      assert.ok(g.paths < 40, `a few paths, not one per batch (${g.paths})`); assert.equal(g.dots, '', 'no dots with more than 400 batches');
      assert.ok(g.merkle < .8, 'a full day keeps fine lines');
      if (width >= 760) { assert.ok(g.boxLeft > g.left + g.w, 'the box is right of the drawing'); assert.ok(Math.abs(g.boxMid - g.mid) < 4, 'centred beside it'); assert.ok(g.w >= Math.min(600, g.col - 300) - 1); }
      else { assert.ok(Math.abs(g.w - Math.min(600, g.col)) < 1, 'as wide as the column'); assert.ok(g.under >= 0 && g.under < 40, `no empty space under it (${g.under})`); }
      if (width === 390 && !big) {
        const t0 = await page.evaluate(() => performance.now());
        await tapAt(page, Math.PI); const mid = Number(await svg(page, 'picked')); assert.ok(Math.abs(mid - 720) < 60, `a tap at the bottom picks a batch from the middle of the day (${mid})`);
        await pickKeys(page, 700);
        await page.locator('#roots svg').press('ArrowRight'); assert.equal(await svg(page, 'picked'), '701');
        const per = (await page.evaluate(() => performance.now()) - t0) / (Math.abs(mid - 700) + 2);
        c.block += 300; c.add(10, 3); await page.clock.runFor(66_000);
        await page.waitForSelector('#roots .hl.new.grow[data-id="1440"]', { timeout: 10000 });
        await page.clock.runFor(2000); assert.equal(await svg(page, 'picked'), '701', 'a new batch keeps the picked one');
        console.log(`1,440 batches: ${g.paths} paths, ${per.toFixed(0)} ms a key`);
      }
      if (browserName === 'chromium' && !big) await page.locator(width >= 760 ? '.tree-wrap' : '#roots').screenshot({ path: `${OUT}/proof-tree-${width}-${NET}.png` });
      if (big) { const h = await page.locator('#picked h3').boundingBox(); assert.ok(h.x + h.width <= width); }
      assert.deepEqual(errors, []); await ctx.close();
      c.batches.splice(1440); c.block = HEAD;
    }
  }
} finally { await b.close(); }
