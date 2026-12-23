// E2E (demo stack with R0_DEMO_SECOND_PROVIDER=1), U-speed:
// 1. a new chat starts with the gateway's defaultModel (here provider B's model, set in the config on the way);
// 2. touching the page while the check is fresh starts no new check; once it is due (a test margin that only renews
//    earlier) a touch renews it in the background, with a new nonce, and the badge stays passing;
// 3. U-speed2: every message to a model marked quickAuto goes with its least thinking level; Think longer (under the
//    box, one message; or on an answer, asked again, also when Compare holds it) sends none; the switch under the box
//    does not follow into a new chat; the Settings switch turns the default off. 390 px.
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
// 3. U-speed2: short thinking by default, Think longer for one message or one answer, Settings switch
const box = p.locator('textarea').first();
const ask = async (t) => {
  const n = await p.locator('.user-text').count();
  await box.fill(t); await p.locator('.send').click(); await p.locator('.user-text').nth(n).waitFor(); await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  return p.locator('.msg.assistant').last().innerText();
};
const longer = p.locator('.longer-toggle');
assert.equal(await p.locator('.quick-toggle').count(), 0, 'no Quick pill where short thinking is the default');
assert.equal(await longer.getAttribute('aria-pressed'), 'false');
const a1 = await ask('Why is the sky blue?');
assert.match(a1, /thinking: low/, 'short thinking by default');
const a2 = await ask('Please explain in detail, with the history of the idea and the physics behind it, why the daytime sky looks blue to us while sunsets look red and orange instead.');
assert.match(a2, /thinking: low/, 'also for a long question');
await longer.click();
assert.equal(await longer.getAttribute('aria-pressed'), 'true');
await p.screenshot({ path: `${out}/u-speed2-think-longer-390.png`, caret: 'initial' });
const a3 = await ask('Prove that there are infinitely many primes.');
assert.doesNotMatch(a3, /thinking:/, 'Think longer: no level');
assert.equal(await longer.getAttribute('aria-pressed'), 'false', 'for one message only');
assert.equal(await p.locator('.think-longer').count(), 0, 'no Think longer on an answer that already thought longer');
const a4 = await ask('And why are sunsets red?');
assert.match(a4, /thinking: low/, 'next message short again');
const again = p.locator('.msg.assistant').last().locator('.think-longer');
await again.click();
await p.waitForFunction(() => { const a = [...document.querySelectorAll('.msg.assistant')].pop(); return a && !/thinking:/.test(a.textContent) && /demo mode/i.test(a.textContent); }, null, { timeout: 60000 });
await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
assert.equal(await p.locator('.user-text').count(), 4, 'asked again, not a new question');
// Compare on, second model still being checked: Think longer on an answer waits for it and then still asks with no
// level (it used to resume as a plain "ask again", short thinking).
const a6 = await ask('Why is snow white?');
assert.match(a6, /thinking: low/);
await p.route('**/relay', async (x) => { await new Promise((ok) => setTimeout(ok, 2500)); await x.continue().catch(() => {}); });
await p.getByRole('button', { name: 'Compare', exact: true }).click();
await p.locator('.msg.assistant').last().locator('.think-longer').click();
await p.getByText('checking the second model, then both answer').waitFor({ timeout: 2000 });
await p.locator('.cmp-col').nth(1).waitFor({ timeout: 60000 });
await p.unroute('**/relay');
await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
await p.waitForFunction(() => [...document.querySelectorAll('.cmp-col')].every((c) => /demo mode/i.test(c.textContent)), null, { timeout: 60000 });
for (const i of [0, 1]) assert.doesNotMatch(await p.locator('.cmp-col').nth(i).innerText(), /thinking:/, `held Think longer, column ${i}: no level`);
assert.equal(await p.locator('.user-text').count(), 5, 'asked again, not a new question');
await p.getByRole('button', { name: 'Compare', exact: true }).click();
// The switch under the box is for one message in this chat: opening another chat turns it off.
await longer.click();
assert.equal(await longer.getAttribute('aria-pressed'), 'true');
await p.getByRole('button', { name: 'Menu', exact: true }).click();
await p.getByRole('button', { name: 'New chat', exact: true }).click();
await p.waitForFunction(() => !document.querySelector('.user-text'));
await p.waitForFunction(() => document.querySelector('.longer-toggle')?.getAttribute('aria-pressed') === 'false', null, { timeout: 3000 }).catch(() => assert.fail('Think longer does not follow into another chat'));
await acctItem(p, 'Settings');
const sw = p.getByLabel(/Ask for short thinking by default/);
assert.equal(await sw.isChecked(), true, 'on by default');
assert.match(await p.getByText(/Ask for short thinking by default/).innerText(), /Demo model \(simulated, provider B\) today/);
await sw.uncheck();
await p.keyboard.press('Escape');
assert.equal(await p.evaluate(() => localStorage.getItem('r0-quick-auto')), '0');
assert.equal(await longer.count(), 0, 'switch off: no Think longer pill');
assert.equal(await p.locator('.quick-toggle').getAttribute('aria-pressed'), 'false', 'the Quick pill is back');
const a5 = await ask('Why is grass green?');
assert.doesNotMatch(a5, /thinking:/, 'switch off: no level');
assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page wider than the screen');
assert.deepEqual(errors, []);
console.log('ok');
await b.close();
