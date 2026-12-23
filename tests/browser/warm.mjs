// E2E (demo stack with R0_DEMO_SECOND_PROVIDER=1), U-speed:
// 1. a new chat starts with the gateway's defaultModel (here provider B's model, set in the config on the way);
// 2. touching the page while the check is fresh starts no new check; once it is due (a test margin that only renews
//    earlier) a touch renews it in the background, with a new nonce, and the badge stays passing;
// 3. Quick for short questions: a short question to a model marked quickAuto goes with the low thinking level and
//    the answer says so; a long one does not; the Settings switch turns it off. 390 px.
// Usage: node tests/browser/warm.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { waitCredits, acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/', out = process.argv[3] ?? '/tmp/r0-warm';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch(), errors = [];
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
p.setDefaultTimeout(15000);
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await p.addInitScript(() => { globalThis.__r0trace = []; });
await p.route('**/api/config', async (r) => {
  const res = await r.fetch(); const c = await res.json();
  for (const m of c.models) if (m.quick) m.quickAuto = true;
  c.defaultModel = 'demo-b/llama-sim';
  await r.fulfill({ response: res, json: c });
});
const reports = () => p.evaluate(() => globalThis.__r0trace.filter((t) => / report$/.test(t.label)).length);
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await waitCredits(p, { min: 5 }, 30000);
await p.waitForTimeout(1500);
// 1. start model
const btn = (await p.locator('button.model, .model-btn, [aria-label^="Model"]').first().innerText()).replace(/\s+/g, ' ');
assert.match(btn, /provider B/, `start model: ${btn}`);
// 2. fresh: touches start nothing
const n0 = await reports();
assert.ok(n0 >= 1, 'the start model was checked');
await p.locator('textarea').first().click(); await p.keyboard.press('a'); await p.keyboard.press('Backspace');
await p.evaluate(() => { dispatchEvent(new Event('focus')); dispatchEvent(new Event('pageshow')); document.dispatchEvent(new Event('visibilitychange')); });
await p.waitForTimeout(1500);
assert.equal(await reports(), n0, 'a fresh check is not renewed');
// due: one touch renews it once, in the background
await p.evaluate(() => localStorage.setItem('r0-renew-margin-ms', String(10 * 60_000)));
await p.mouse.click(5, 300); await p.mouse.click(5, 300); await p.mouse.click(5, 300);
await p.waitForFunction((n) => globalThis.__r0trace.filter((t) => / report$/.test(t.label)).length > n, n0, { timeout: 15000 });
await p.waitForTimeout(800);
assert.equal(await reports(), n0 + 1, 'one renewal at a time');
await p.evaluate(() => localStorage.removeItem('r0-renew-margin-ms'));
assert.match(await p.locator('.badge').first().innerText(), /Demo mode|Verified/, 'badge still passing');
// 3. Quick for short questions
const box = p.locator('textarea').first();
const ask = async (t) => {
  const n = await p.locator('.user-text').count();
  await box.fill(t); await p.locator('.send').click(); await p.locator('.user-text').nth(n).waitFor(); await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  return p.locator('.msg.assistant').last().innerText();
};
assert.equal(await p.locator('.quick-toggle').getAttribute('aria-pressed'), 'false', 'Quick itself stays off');
const a1 = await ask('Why is the sky blue?');
assert.match(a1, /thinking: low/, 'short question: low level');
assert.match(a1, /Quick: a short question/, 'the answer says so');
await p.screenshot({ path: `${out}/u-speed-quick-auto-390.png`, caret: 'initial' });
const a2 = await ask('Please explain in detail, with the history of the idea and the physics behind it, why the daytime sky looks blue to us while sunsets look red and orange instead.');
assert.doesNotMatch(a2, /thinking:/, 'long question: no level');
assert.doesNotMatch(a2, /Quick: a short question/);
await acctItem(p, 'Settings');
const sw = p.getByLabel(/Ask for less thinking when a question is short/);
assert.equal(await sw.isChecked(), true, 'on by default');
assert.match(await p.getByText(/Ask for less thinking when a question is short/).innerText(), /Demo model \(simulated, provider B\) today/);
await sw.uncheck();
await p.keyboard.press('Escape');
assert.equal(await p.evaluate(() => localStorage.getItem('r0-quick-auto')), '0');
const a3 = await ask('Why is grass green?');
assert.doesNotMatch(a3, /thinking:/, 'switch off: no level');
assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page wider than the screen');
assert.deepEqual(errors, []);
console.log('ok');
await b.close();
