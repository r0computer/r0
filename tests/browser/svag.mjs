// E2E (fresh demo stack), SVAG-in: the hidden entry #/svag switches the chip on for this device and opens a chat with
// three example questions. Matching happens on the device: SVAG (a fake here) sees only r0's list requests until the
// chip is tapped, then the wallet's two lookups, with no user address. The record is attached as data. SVAG answering
// 429 or being down: one plain sentence, and the message still goes. Without #/svag nobody sees the chip. 390 px.
//   R0_SVAG=http://127.0.0.1:18546 bash scripts/demo-stack.sh start   (fresh: the gateway keeps answers 5 minutes)
// Usage: node tests/browser/svag.mjs <appUrl> <outDir> [x]   (x: the X in-app browser's user agent)
import { chromium } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
const url = (process.argv[2] ?? 'http://127.0.0.1:14173/').replace(/#.*$/, '');
const out = process.argv[3] ?? '/tmp/r0-svag';
const xApp = process.argv[4] === 'x';
fs.mkdirSync(out, { recursive: true });
const W = '0x796EfFE3AF0730F948aEB5e94552A31ded390FD7', W2 = '0x177A49B83a8c62FB11A7b03E36D57ecE73702d64', T = '0x737A182d2563B7c2f3e3BD23D689193746Cf5601';
const TX = '0xb15b439417d5696639745061f9902efbaccb1579c081ded600f2b486d748c106';
const asked = [];
let mode = 'ok';
const svag = http.createServer((req, res) => {
  asked.push({ url: req.url, xff: req.headers['x-forwarded-for'] });
  res.setHeader('content-type', 'application/json');
  if (mode === 'busy' && !req.url.startsWith('/api/v1/launches?')) { res.statusCode = 429; res.end('{"error":"slow down"}'); return; }
  const p = req.url.replace('/api/v1/', '');
  const send = (o) => res.end(JSON.stringify(o));
  if (p.startsWith('launches?')) return send({ tokens: [{ address: T, name: 'Sign', symbol: 'SIGN', creator: '@mksvibe' }] });
  if (p === 'payouts') return send({ totals: { wallets: 2430 } });
  if (p === `wallets/${W}`) return send({ address: W, stocksReceived: { antc: '0.58010449', payouts: 106, rank: 1, lastAt: '2026-12-29T03:25:42.000Z', latest: [{ amountAntc: '0.00328865', tx: TX, at: '2026-12-29T03:25:42.000Z' }] },
    holderRewards: { antc: 0.00113269, usd: 0.16, days: 3, payouts: [] }, qualifiesForHolderRewards: true, claudePrizes: [], launchedTokenDividends: [] });
  if (p === `earned/${W}?limit=1`) return send({ address: W, totalAntc: '0.58010449', payouts: 106, firstAt: '2026-12-13T14:47:19.000Z', lastAt: '2026-12-29T03:25:42.000Z', items: [] });
  res.statusCode = 404; send({ error: 'not found' });
}).listen(18546, '127.0.0.1');

const b = await chromium.launch();
const errors = [], direct = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.11` },
    ...(xApp ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.70' } : {}) });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('request', (q) => { if (q.url().includes(':18546') || q.url().includes('svagbot') || q.url().includes('/svag/')) direct.push(q.url()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const box = p.locator('textarea').first(), chip = p.locator('.svag-chip');
  // without the hidden entry: no chip, no list request
  await box.fill(`How much has ${W} earned from SVAG?`);
  await p.waitForTimeout(1500);
  assert.equal(await chip.count(), 0, 'chip without #/svag');
  assert.deepEqual(asked, [], 'SVAG was asked before #/svag');
  await box.fill('');
  // the hidden entry: a new chat with the three examples, the link leaves the address bar
  await p.goto('about:blank'); // a link tapped elsewhere opens a fresh page (an open tab reloads on the hash change)
  await p.goto(url + '#/svag');
  await p.locator('.starter').first().waitFor({ timeout: 30000 });
  assert.ok(!p.url().includes('#/svag'), 'the link stays in the address bar');
  const starters = await p.locator('.starter').allInnerTexts();
  assert.equal(starters.length, 3); assert.match(starters[0], /earned from SVAG/); assert.match(starters[1], /\$SVAG/); assert.match(starters[2], /@mksvibe/);
  await p.screenshot({ path: `${out}/svag-start-390.png`, caret: 'initial' });
  await auditOrThrow(p, 'svag start 390');
  await p.locator('.starter').first().click();
  await chip.waitFor({ timeout: 20000 });
  assert.equal(await chip.innerText(), 'Ask SVAG about 0x796E…0FD7');
  assert.deepEqual(asked.map((a) => a.url), ['/api/v1/launches?limit=100&sort=new', '/api/v1/payouts'], 'only the list before a tap');
  await p.screenshot({ path: `${out}/svag-chip-390.png`, caret: 'initial' });
  await chip.click();
  await p.locator('.doc-chip').getByText(/svag 0x796E/).waitFor({ timeout: 30000 });
  const lookups = asked.slice(2).map((a) => a.url);
  assert.deepEqual(lookups, [`/api/v1/wallets/${W}`, `/api/v1/earned/${W}?limit=1`]);
  assert.ok(asked.every((a) => a.xff === undefined), 'the visitor address reached SVAG');
  assert.match(await p.locator('.stock-told').innerText(), /^Sent: only this address, through r0's relay to r0's server, which asked SVAG\. SVAG sees that r0's server asked about it, not who asked\./);
  assert.equal(await chip.count(), 0, 'an attached record has no chip');
  await p.screenshot({ path: `${out}/svag-attached-390.png`, caret: 'initial' });
  await auditOrThrow(p, 'svag attached 390');
  await p.locator('.send').click();
  const guard = p.getByRole('button', { name: /Send anyway|Send as it is/ });
  if (await guard.first().isVisible().catch(() => false)) await guard.first().click();
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  assert.match(await p.locator('.msg.assistant').last().innerText(), /attached document/);
  assert.match(await p.locator('.msg.user .doc').last().innerText(), /^Asked SVAG: 0x796E…0FD7\s+\(SVAG's record went with this message, encrypted\)/);
  assert.equal(await p.locator('.doc-instructions').count(), 0, 'r0\'s own record flagged as written to an AI');
  // SVAG answering 429: one plain sentence, the message still goes, without a record
  mode = 'busy';
  await box.fill(`what has ${W2} earned on svag`);
  await chip.waitFor({ timeout: 20000 });
  await chip.click();
  await p.getByText(/^SVAG is not answering right now \(too many requests\)\. Try again in a minute; your message can still be sent without it\.$/).waitFor({ timeout: 30000 });
  await p.screenshot({ path: `${out}/svag-busy-390.png`, caret: 'initial' });
  assert.equal(await p.locator('.stock-told').count(), 0, 'the line is shown once');
  await p.locator('.send').click();
  if (await guard.first().isVisible().catch(() => false)) await guard.first().click();
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  assert.equal(await p.locator('.doc-chip').getByText(/svag 0x177A/).count(), 0, 'a record was attached although SVAG refused'); // the demo model counts documents in the whole chat
  // earnings without a wallet: one line asks for it
  await box.fill('how much have I earned from svag?');
  await p.locator('.svag-need').waitFor({ timeout: 20000 });
  assert.equal(await p.locator('.svag-need').innerText(), 'To ask SVAG what a wallet has earned, add the wallet address to your message.');
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page wider than the screen');
  assert.deepEqual(direct, [], 'the browser called SVAG or the route directly');
  assert.deepEqual(errors, []);
  // NIGHT-46a: at 200% browser text the example with the wallet address made the empty state wider than the phone and
  // cut all three examples at the right edge (the message list hid it from the page-width check).
  {
    const c2 = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.12` } });
    const q = await c2.newPage(); q.setDefaultTimeout(15000);
    const s = await c2.newCDPSession(q); await s.send('Page.enable'); await s.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 13 } });
    await q.goto(url); await q.getByText('Skip intro').click(); await q.getByText('Start without a lock').click();
    await q.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
    await q.goto(url + '#/svag'); await q.locator('.starter').first().waitFor();
    await q.screenshot({ path: `${out}/svag-start-390-text200.png`, caret: 'initial' });
    await auditOrThrow(q, 'svag start 390 at 200% text');
    for (const r of await q.locator('.starter').evaluateAll((es) => es.map((e) => e.getBoundingClientRect().right))) assert.ok(r <= 390, `example past the right edge (${r})`);
    await c2.close();
  }
  console.log(JSON.stringify({ ok: true, asked: asked.map((a) => a.url) }));
} finally { await b.close(); svag.close(); }
