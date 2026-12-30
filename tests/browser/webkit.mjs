// U-safari: full model check + one message in the browser engine of every iPhone (run with R0_BROWSER=webkit,
// see scripts/webkit-run.sh; R0_DEVICE=iphone for an iPhone 15 viewport, touch and user agent). _browser.mjs removes
// ReadableStream async iteration first, as iOS Safari lacks it.
//   node tests/browser/webkit.mjs <app url> <out dir> [--no-send] [--restore /tmp/r0-op] [--model substring]
// --restore: production. Blocks the public free-credit claim and restores operator credits from an encrypted backup
// made by tools/operator-credits.ts, so the one live message is paid from the operator grant.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { chromium, browserName } from './_browser.mjs';
import { everyCheck } from './_acct.mjs';
import { acctItem } from './_acct.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf('--' + k); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const noSend = args.includes('--no-send'); if (noSend) args.splice(args.indexOf('--no-send'), 1);
const restore = opt('restore'), modelWanted = opt('model');
const [url, out = '/tmp/r0t'] = args;
if (!url) { console.error('usage: webkit.mjs <app url> <out dir> [--no-send] [--restore DIR] [--model substring]'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const tag = `${browserName}-${process.env.R0_DEVICE || 'desktop'}`;

const b = await chromium.launch();
// demo stack: a random client address so the demo gateway's free-credit limit per address does not bite
const xff = restore || /^https:/.test(url) ? {} : { extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } };
const p = await b.newPage({ ...xff, ...(process.env.R0_DEVICE ? {} : { viewport: { width: 1280, height: 860 } }) });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
let freeClaims = 0;
if (restore) await p.route('**/api/credits/free', (r) => { freeClaims++; return r.abort(); });
const drawer = async () => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };

const fail = async (what, e) => {
  await p.screenshot({ path: `${out}/${tag}-fail.png` }).catch(() => {});
  console.log('FAILED:', what, '\nerrors:', errors.slice(0, 8), '\npage:', (await p.locator('body').innerText().catch(() => '')).slice(0, 1500));
  await b.close(); throw e ?? new Error(what);
};
const t0 = Date.now();
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();

const pick = async () => {
  await p.locator('.badge:not(.busy)').waitFor({ timeout: 120000 }).catch((e) => fail('first model check', e));
  await p.locator('button.model, .model-btn, [aria-label^="Model"]').first().click();
  const opt = p.locator('.picker-opt').filter({ hasText: modelWanted });
  if (await opt.count() !== 1) await fail(`--model ${modelWanted} matches ${await opt.count()} options`);
  await opt.first().click();
};
// P6d: with --restore the page reloads after the restore, so the model is picked after it (else the default answers).
if (modelWanted && !restore) await pick();
// a final result that holds for 2 s (after unlock the app re-checks the start model once more, U4)
const settled = () => p.waitForFunction(() => { const t = document.querySelector('.badge')?.textContent ?? ''; return /Verified|Partly|Demo mode|Blocked|Not verified/.test(t) && !/Checking|Verifying/.test(t); }, null, { timeout: 120000 });
try { for (let i = 0; i < 30; i++) { await settled(); const a = await p.locator('.badge').first().textContent(); await p.waitForTimeout(2000); if ((await p.locator('.badge').first().textContent()) === a) break; } }
catch (e) { await fail('model check did not finish', e); }
const badge = await p.evaluate(() => document.querySelector('.badge')?.textContent?.trim() ?? '');
console.log(`[${tag}] badge after ${((Date.now() - t0) / 1000).toFixed(1)} s: ${badge}`);
await p.locator('.badge').first().click();
await everyCheck(p); await p.getByText('Re-verify now').waitFor({ timeout: 20000 });
const panel = await p.locator('[role="dialog"]').first().innerText().catch(() => '');
// before any screenshot (with R0_WEBKIT_SHOTS=1, Playwright's WebKit screenshots add a <style> the page watch reports)
if ((await p.locator('body').innerText()).includes('most likely a browser')) await fail('page watch notice on a clean page');
await p.screenshot({ path: `${out}/${tag}-verify.png` });
if (/Blocked|Not verified/.test(badge) || /undefined is not a function/.test(panel)) await fail(`model blocked in ${tag}: ${panel.slice(0, 600)}`);
await p.keyboard.press('Escape');

if (restore) {
  await drawer(); await acctItem(p, 'Settings');
  await p.getByRole('heading', { name: 'Your data' }).waitFor();
  await p.getByRole('button', { name: 'Restore from a backup' }).click();
  await p.getByLabel('Backup file').setInputFiles(`${restore}/credits.r0backup.json`);
  await p.locator('#bk-open').fill(fs.readFileSync(`${restore}/pass`, 'utf8').trim());
  await p.getByRole('button', { name: 'Restore', exact: true }).click();
  await p.getByText(/Restored: .*\d+ credits/).waitFor({ timeout: 120000 }).catch((e) => fail('restore operator credits', e));
  await p.keyboard.press('Escape');
  await p.goto(url); // back to the chat
  await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 120000 }).catch((e) => fail('model check after restore', e));
  if (modelWanted) {
    await pick();
    try { for (let i = 0; i < 30; i++) { await settled(); const a = await p.locator('.badge').first().textContent(); await p.waitForTimeout(2000); if ((await p.locator('.badge').first().textContent()) === a) break; } }
    catch (e) { await fail('model check did not finish', e); }
    const b2 = await p.evaluate(() => document.querySelector('.badge')?.textContent?.trim() ?? '');
    console.log(`[${tag}] badge for ${modelWanted}: ${b2}`);
    if (/Blocked|Not verified/.test(b2)) await fail(`model blocked: ${modelWanted}`);
  }
}

if (!noSend) {
  await p.locator('textarea').fill('Reply with one word: hello');
  await p.locator('.send').click();
  try {
    await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 120000 });
    await p.locator('.receipt-act:not(.r-wait)').first().waitFor({ timeout: 60000 });
  } catch (e) { await fail('message did not complete', e); }
  const answer = (await p.locator('.msg.assistant').last().innerText()).trim();
  assert.ok(answer.length > 0, 'empty answer');
  console.log(`[${tag}] answer: ${answer.slice(0, 80).replace(/\s+/g, ' ')}`);
  if (modelWanted) {
    // U-picker: the provider is named only in the verification sheet (and the receipt).
    await p.locator('.badge').click();
    const via = (await p.locator('.sheet .operator').innerText({ timeout: 10000 }).catch(() => '')).trim();
    await p.keyboard.press('Escape');
    const btn = (await p.locator('button.model, .model-btn, [aria-label^="Model"]').first().innerText()).replace(/\s+/g, ' ');
    console.log(`[${tag}] answered by: ${btn} ${via}`);
  }
  await p.screenshot({ path: `${out}/${tag}-answer.png` });
}
const real = errors.filter((e) => !/Failed to load resource|credits\/free/.test(e));
assert.deepEqual(real.filter((e) => /is not a function|TypeError/.test(e)), [], 'type errors on the page');
if (restore) console.log(`[${tag}] public free-credit claims blocked: ${freeClaims}`);
console.log(`[${tag}] ok: verify${noSend ? '' : ' + message'} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
await b.close();
