// U-pickwait (demo stack): a tap on a model whose check still runs is kept: the row says so and the model is picked
// when the check passes. Closing the list drops the wish. usage: node tests/browser/pickwait.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-pickwait'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const run = async (keep) => {
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  let hold = false, release; const gate = new Promise((ok) => { release = ok; });
  await p.route('**/*', async (r) => { if (hold && r.request().method() === 'POST') await gate; r.continue().catch(() => {}); });
  await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 20000 });
  hold = true;
  const name = () => p.locator('.model-btn').innerText();
  await p.locator('.model-btn').click();
  await p.locator('.picker-opt', { hasText: 'Demo model 2' }).click();
  await p.getByText('Picked when its check passes').waitFor({ timeout: 5000 });
  assert.match(await name(), /Demo model \(/);
  if (keep) await p.screenshot({ path: `${out}/pickwait-mobile.png`, caret: 'initial' });
  else { await p.getByRole('button', { name: 'Close model list' }).click(); await p.locator('.picker-list').waitFor({ state: 'detached' }); }
  release();
  if (keep) await p.locator('.model-btn', { hasText: 'Demo model 2' }).waitFor({ timeout: 15000 });
  else { await p.waitForTimeout(1500); assert.match(await name(), /Demo model \(/, 'picked although the list was closed'); }
  assert.equal(await p.locator('.picker-list').count(), 0);
  assert.deepEqual(errors, []);
  await p.close();
};
await Promise.all([run(true), run(false)]);
console.log(JSON.stringify({ ok: true }));
await b.close();
