// E2E (fresh demo stack), K1-fix: "amdc fiyatı ne?" (any case, any language, endings) finds AMDc on the device. Sending
// it without keldrin's record asks once: Only this time / No / Always. "No" sends without and the button under the
// answer fetches the record and answers the same question again (no retyping, no new message). Always checks before
// sending. A plain stock name ("amd hissesi") offers the check but is not taken for the token. Turkish letters use the
// app's own font (Latin Extended subset). 390 px phone.
//   R0_KELDRIN=http://127.0.0.1:18545 bash scripts/demo-stack.sh start   (fresh: the gateway keeps the list 6 hours)
// Usage: node tests/browser/k1fix.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import { acctItem, settingsPage } from './_acct.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-k1fix';
fs.mkdirSync(out, { recursive: true });
const AMD = '0xb200000000000000000000000000000000000a4d', NVDA = '0xb20000000000000000000078ee7ce2fE4908108C';
const asked = [];
const record = (token, symbol) => ({ data: { token, symbol, status: 'insufficient_information', status_rule: 'insufficient_information if any check is unknown',
  checks: [{ id: 'identity', result: 'pass', code: 'identity_verified', detail: 'Contract, symbol, decimals and multiplier match', observed_at: '2026-12-23T16:28:06Z', evidence: { observed_block: '73922075' } },
    { id: 'nav_feed', result: 'unknown', code: 'no_nav_feed', detail: 'No official NAV feed is published', observed_at: '2026-12-23T16:28:06Z', evidence: null },
    { id: 'dex_price', result: 'pass', code: 'dex_price_verified', detail: 'A live DEX price was read from an independently verified pool', observed_at: '2026-12-23T16:28:06Z', evidence: { price_usd: '474.71', venue: 'aerodrome_cl', quote: 'USDC', block: '74264553' } }] } });
const node = http.createServer((req, res) => {
  asked.push({ url: req.url, client: req.headers['x-keldrin-client'], xff: req.headers['x-forwarded-for'] });
  res.setHeader('content-type', 'application/json');
  if (req.url === '/v1/assets') {
    res.end(JSON.stringify({ data: [
      { chain_id: 8453, contract_address: AMD, symbol: 'AMDc', name: 'Advanced Micro Devices, Inc.', identity_state: 'verified' },
      { chain_id: 8453, contract_address: NVDA, symbol: 'NVDAc', name: 'NVIDIA Corporation', identity_state: 'verified' },
      { chain_id: 8453, contract_address: '0xb200000000000000000000000000000000000d15', symbol: 'DISc', name: 'The Walt Disney Company', identity_state: 'verified' },
    ], meta: {} }));
    return;
  }
  for (const [c, s] of [[AMD, 'AMDc'], [NVDA, 'NVDAc']]) if (req.url === `/v1/assets/${c}/check`) {
    res.setHeader('x-keldrin-resolved-symbol', s); res.setHeader('x-keldrin-resolved-contract', c);
    res.end(JSON.stringify(record(c, s))); return;
  }
  res.statusCode = 400; res.end(JSON.stringify({ error: { message: 'unknown' } }));
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [], direct = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 250)}` } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('request', (q) => { if (q.url().includes(':18545') || q.url().includes('keldrin') || q.url().includes('/stocks/')) direct.push(q.url()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const box = p.locator('textarea').first(), chip = p.locator('.stock-chip'), ask = p.locator('.stock-ask'), again = p.locator('.stock-again button');
  const checks = () => asked.filter((a) => a.url.endsWith('/check'));
  const done = () => p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  const lastAnswer = () => p.locator('.msg.assistant').last().innerText();
  const users = () => p.locator('.msg.user').count();

  // 1. the owner's message: lower case, Turkish; the chip names the token
  await box.fill('amdc fiyatı ne?');
  await chip.first().waitFor({ timeout: 20000 });
  assert.deepEqual(await chip.allInnerTexts(), ['Check AMDc with keldrin']);
  // 2. sent without a tap: asked once, nothing leaves, the text stays
  await p.locator('.send').click();
  await ask.waitFor();
  assert.match(await ask.innerText(), /Check stock tokens with keldrin\?[\s\S]*names AMDc, a tokenized stock on Base[\s\S]*Only the token address is sent/);
  assert.deepEqual(await ask.getByRole('button').allInnerTexts(), ['Always', 'Only this time', 'No']);
  assert.equal(checks().length, 0); assert.equal(await users(), 0); assert.equal(await box.inputValue(), 'amdc fiyatı ne?');
  await p.screenshot({ path: `${out}/k1fix-ask-390.png`, caret: 'initial' });
  await auditOrThrow(p, 'stock ask 390');
  await ask.getByRole('button', { name: 'Only this time' }).click();
  await p.locator('.msg.user .stock-checked').first().waitFor({ timeout: 30000 });
  await p.locator('.msg.assistant').first().waitFor();
  await done();
  assert.equal(await ask.count(), 0, 'the question is gone after Only this time');
  assert.equal(checks().length, 1); assert.equal(checks()[0].url, `/v1/assets/${AMD}/check`); assert.equal(checks()[0].xff, undefined);
  assert.match(await p.locator('.msg.user .stock-checked').last().innerText(), /Checked with keldrin: AMDc/);
  let a = await lastAnswer();
  assert.match(a, /attached document/); assert.doesNotMatch(a, /stock rule/);
  assert.equal(await again.count(), 0, 'no button when the record went along');
  // Turkish letters are drawn with the app's own font (the Latin Extended file was loaded)
  await box.fill('ğ ş İ test');
  await p.waitForFunction(() => [...document.fonts].some((f) => f.family.includes('Plex Sans') && /U\+100-2BA/i.test(f.unicodeRange) && f.status === 'loaded'), null, { timeout: 10000 });
  await p.screenshot({ path: `${out}/k1fix-checked-390.png`, caret: 'initial' });

  // 3. "Only this time" asks again next time; "No" sends without and does not ask again
  await box.fill("AMDC'nin fiyatı?");
  await p.locator('.send').click();
  await ask.waitFor();
  const before = await users();
  await ask.getByRole('button', { name: 'No' }).click();
  await p.waitForFunction((k) => document.querySelectorAll('.msg.user').length > k, before);
  await done();
  assert.equal(await ask.count(), 0, 'the question is gone after No');
  assert.equal(checks().length, 1, 'No sent nothing to keldrin');
  a = await lastAnswer();
  assert.match(a, /r0's stock rule for: AMDc\./);
  // 4. the button under that answer: one tap, the same question answered again with the record
  await again.waitFor();
  assert.equal(await again.innerText(), 'Check AMDc with keldrin');
  const n = await users();
  await p.screenshot({ path: `${out}/k1fix-again-390.png`, caret: 'initial' });
  await auditOrThrow(p, 'stock again 390');
  await again.click();
  // (the demo model counts documents in the whole chat, so wait for the record on this question and the new answer)
  await p.waitForFunction(() => [...document.querySelectorAll('.msg.user')].at(-1)?.querySelector('.stock-checked') && !/stock rule/.test([...document.querySelectorAll('.msg.assistant')].at(-1)?.innerText ?? 'stock rule'), null, { timeout: 60000 });
  await done();
  assert.equal(checks().length, 1, "r0's server answers the same token from its 5-minute cache");
  assert.equal(await users(), n, 'asked again in place, no new message');
  assert.equal((await p.locator('.msg.user .user-text').last().innerText()).trim(), "AMDC'nin fiyatı?");
  assert.match(await p.locator('.msg.user .stock-checked').last().innerText(), /Checked with keldrin: AMDc/);
  assert.doesNotMatch(await lastAnswer(), /stock rule/);
  assert.equal(await again.count(), 0);
  // 5. after No: no question, the rule goes along, the button is there
  await box.fill('nvdac?');
  await p.locator('.send').click();
  await done();
  assert.equal(await ask.count(), 0);
  assert.match(await lastAnswer(), /r0's stock rule for: NVDAc\./);
  await again.waitFor();
  // 6. Settings: Always checks before sending
  await settingsPage(p, 'Stock tokens'); // APP-look: Settings > Stock tokens
  await p.getByRole('radio', { name: /Always check with keldrin before sending/ }).check();
  await p.keyboard.press('Escape');
  await box.fill('is nvdac real?');
  await p.locator('.send').click();
  await p.locator('.msg.user .stock-checked').nth(2).waitFor({ timeout: 30000 });
  await done();
  assert.equal(await ask.count(), 0);
  assert.equal(checks().length, 2);
  assert.match(await p.locator('.msg.user .stock-checked').last().innerText(), /Checked with keldrin: NVDAc/);
  assert.doesNotMatch(await lastAnswer(), /stock rule/);
  // 7. a plain stock name: offered, not assumed (no automatic check even with Always); a word symbol stays a word
  await box.fill('amd hissesi ne kadar?');
  await chip.first().waitFor({ timeout: 20000 });
  assert.deepEqual(await chip.allInnerTexts(), ['Check AMDc (tokenized Advanced Micro Devices) with keldrin']);
  await p.locator('.send').click();
  await done();
  assert.equal(checks().length, 2, 'a plain stock name is not checked on its own');
  assert.match(await lastAnswer(), /r0's stock rule for: AMDc\./);
  await again.waitFor();
  await box.fill('my scratched disc');
  await p.waitForTimeout(1200);
  assert.equal(await chip.count(), 0, 'disc is a word');
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page wider than the screen');
  assert.deepEqual(direct, [], 'the browser called keldrin or the route directly');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, asked: asked.map((x) => x.url) }));
} finally { await b.close(); node.close(); }
