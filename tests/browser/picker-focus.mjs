// Regression (demo stack): the model picker must never steal focus. Open it and press Escape at once, or click
// outside it, then into the message box, then type and press Enter: the message must send every time.
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const errors = [];
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
const sendOne = async (n, how) => {
  await p.locator('.model-btn').click();
  if (how === 'escape') { await p.keyboard.press('Escape'); assert.equal(await p.locator('.picker-list').count(), 0, 'Escape did not close the picker'); }
  else { await p.locator('.picker-scrim').click({ position: { x: 195, y: 12 } }); await p.locator('textarea').click(); } // on phones the list is a sheet over a scrim (U-dismiss)
  assert.equal(await p.locator('.picker-list').count(), 0, 'picker still open');
  await p.locator('textarea').fill(`message ${n}`);
  await p.waitForTimeout(50); // longer than one frame: a deferred focus() would fire here
  await p.keyboard.press('Control+Enter');
  await p.locator('.msg.user', { hasText: `message ${n}` }).waitFor({ timeout: 5000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
};
for (let i = 0; i < 4; i++) await sendOne(i, i % 2 ? 'click' : 'escape');
// Escape returns focus to the picker button, not to <body>
await p.locator('.model-btn').click(); await p.keyboard.press('Escape');
assert.equal(await p.evaluate(() => document.activeElement?.className), 'model-btn');
console.log(JSON.stringify({ sends: 4, errors }));
await b.close();
if (errors.length) process.exit(1);
