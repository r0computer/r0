// E2E (fresh demo stack), K1-chat: a message that names a tokenized stock shows "Check NVDAc with keldrin" above the
// message box. The match happens on the device: keldrin (a fake here) sees only r0's list request until the chip is
// tapped, then exactly one Asset Check for that token address, with x-keldrin-client: r0 and no user address. The record
// is attached as data; without it, the request carries r0's no-guessing rule (the demo model reports it). 390 px.
//   R0_KELDRIN=http://127.0.0.1:18545 bash scripts/demo-stack.sh start   (fresh: the gateway keeps the list 6 hours)
// Usage: node tests/browser/stockchip.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-stockchip';
fs.mkdirSync(out, { recursive: true });
const NVDA = '0xb20000000000000000000078ee7ce2fE4908108C', AAPL = '0xb200000000000000000000000000000000000aa1';
const asked = [];
const node = http.createServer((req, res) => {
  asked.push({ url: req.url, client: req.headers['x-keldrin-client'], xff: req.headers['x-forwarded-for'] });
  res.setHeader('content-type', 'application/json');
  if (req.url === '/v1/assets') {
    res.end(JSON.stringify({ data: [
      { chain_id: 8453, contract_address: NVDA, symbol: 'NVDAc', name: 'NVIDIA Corporation', identity_state: 'verified' },
      { chain_id: 8453, contract_address: AAPL, symbol: 'AAPLc', name: 'Apple Inc.', identity_state: 'verified' },
      { chain_id: 8453, contract_address: '0xb200000000000000000000000000000000000a11', symbol: 'AIc', name: 'C3.ai, Inc.', identity_state: 'verified' },
      { chain_id: 8453, contract_address: '0xb200000000000000000000000000000000000e11', symbol: 'WENc', name: "Wendy's Company (The)", identity_state: 'verified' },
    ], meta: {} }));
    return;
  }
  if (req.url === `/v1/assets/${NVDA}/check`) {
    res.setHeader('x-keldrin-resolved-symbol', 'NVDAc'); res.setHeader('x-keldrin-resolved-contract', NVDA);
    res.end(JSON.stringify({ data: { token: NVDA, symbol: 'NVDAc', status: 'review_required', status_rule: 'review_required if any check needs review',
      checks: [{ id: 'identity', result: 'pass', code: 'identity_verified', detail: 'Contract, symbol, decimals and multiplier match', observed_at: '2026-12-23T02:52:00Z', evidence: { observed_block: '74019887' } },
        { id: 'dex_price', result: 'info', code: 'dex_price', detail: 'DEX 133.79 USD on Aerodrome CL', observed_at: '2026-12-23T02:52:00Z', evidence: {} }] } }));
    return;
  }
  res.statusCode = 400; res.end(JSON.stringify({ error: { message: 'unknown' } }));
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [], direct = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.9` } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('request', (q) => { if (q.url().includes(':18545') || q.url().includes('keldrin') || q.url().includes('/stocks/')) direct.push(q.url()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const box = p.locator('textarea').first(), chip = p.locator('.stock-chip');
  const checks = () => asked.filter((a) => a.url.endsWith('/check'));
  // the first message of a fresh chat, no tap: the rule goes with it (the production smoke found answers without it)
  await box.fill('What is the price of NVDA right now? One sentence.');
  await chip.first().waitFor({ timeout: 20000 });
  await p.locator('.send').click();
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  assert.match(await p.locator('.msg.assistant').last().innerText(), /r0's stock rule for: NVDAc\./, 'first message without the rule');
  await box.fill('how is AI changing chips');
  await p.waitForTimeout(1500);
  assert.equal(await chip.count(), 0, 'AI is not a ticker here');
  // K1-wen: the most common crypto word here is not Wendy's stock, in any case, also next to "token"
  for (const t of ['wen token', 'WEN TOKEN?', 'gm, wen moon', '$WEN']) {
    await box.fill(t);
    await p.waitForTimeout(1200);
    assert.equal(await chip.count(), 0, `no chip for "${t}"`);
  }
  await box.fill('is WENc real?');
  await chip.first().waitFor({ timeout: 20000 });
  assert.deepEqual(await chip.allInnerTexts(), ['Check WENc with keldrin']); // the keldrin symbol still counts
  await box.fill('');
  await chip.first().waitFor({ state: 'detached', timeout: 20000 });
  await box.fill('Is NVDA a good buy today, compared with Apple?');
  await chip.first().waitFor({ timeout: 20000 });
  assert.deepEqual(await chip.allInnerTexts(), ['Check NVDAc (tokenized NVIDIA) with keldrin', 'Check AAPLc (tokenized Apple) with keldrin']); // K1-fix: a ticker is the share, the chip says which token
  assert.match(await chip.first().getAttribute('title'), new RegExp(`Sends only NVDAc's token address \\(${NVDA}\\)`));
  assert.deepEqual(asked.map((a) => a.url), ['/v1/assets'], 'only the list, before any tap');
  assert.equal(asked[0].client, 'r0'); assert.equal(asked[0].xff, undefined);
  await p.screenshot({ path: `${out}/k1-chat-chip-390.png`, caret: 'initial' });
  await auditOrThrow(p, 'stock chips 390');
  await chip.first().click();
  await p.locator('.doc-chip').getByText('stock NVDAc').waitFor({ timeout: 30000 });
  assert.equal(checks().length, 1);
  assert.equal(checks()[0].url, `/v1/assets/${NVDA}/check`);
  assert.equal(checks()[0].client, 'r0'); assert.equal(checks()[0].xff, undefined, 'the user address was passed on to keldrin');
  assert.match(await p.locator('.stock-told').innerText(), /^Sent: only the token address of NVDAc, through r0's relay/);
  assert.deepEqual(await chip.allInnerTexts(), ['Check AAPLc (tokenized Apple) with keldrin'], 'an attached stock has no chip');
  assert.equal(await box.inputValue(), 'Is NVDA a good buy today, compared with Apple?', 'the question is kept');
  await p.screenshot({ path: `${out}/k1-chat-attached-390.png`, caret: 'initial' });
  await auditOrThrow(p, 'stock attached 390');
  await p.locator('.send').click();
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  const a1 = await p.locator('.msg.assistant').last().innerText();
  assert.match(a1, /and an attached document/);
  assert.match(a1, /r0's stock rule for: AAPLc\./, 'Apple was named without a record');
  assert.doesNotMatch(a1, /stock rule for: NVDAc/);
  // without any record: the rule names the stock; with none named: no rule
  await box.fill('What is the price of $nvda right now?');
  await chip.first().waitFor();
  await p.locator('.send').click();
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  assert.match(await p.locator('.msg.assistant').last().innerText(), /r0's stock rule for: NVDAc\./);
  await box.fill('Thanks, and how do enclaves work?');
  await p.locator('.send').click();
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  assert.doesNotMatch(await p.locator('.msg.assistant').last().innerText(), /stock rule/);
  assert.equal(checks().length, 1, 'no lookup without a tap');
  // a second tap later: no explanation line again
  await box.fill('And AAPL?');
  await chip.first().click();
  await p.waitForFunction(() => { const c = document.querySelector('.stock-chip'); return c && !c.disabled; }, null, { timeout: 30000 }); // done (this fake knows no Apple record)
  assert.equal(checks().length, 2);
  assert.equal(await p.locator('.stock-told').count(), 0, 'the line is shown once');
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page wider than the screen');
  assert.deepEqual(direct, [], 'the browser called keldrin or the route directly');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, asked: asked.map((a) => a.url) }));
} finally { await b.close(); node.close(); }
