// E2E (demo stack with R0_DEMO_SECOND_PROVIDER=1): web search for one message. The notice, the words that left the
// enclave, the sources behind the link sheet, the credits, the way back when the model did not search, 390 px layout.
// Usage: node tests/browser/websearch.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { openTools, closeTools, tool } from './_look.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { waitCredits } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/', out = process.argv[3] ?? '/tmp/r0-websearch';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch(), errors = [];
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const claims = [];
p.on('response', (r) => { if (/credits\/free/.test(r.url())) claims.push(r.status()); });
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await waitCredits(p, { min: 20 }, 30000).catch((e) => { console.log('free credits did not arrive; claims:', claims, errors); throw e; });
const credits = async () => Number((await p.locator('.acct-row').getAttribute('data-credits')).match(/\d+/)[0]);
const box = p.locator('textarea').first();
// APP-look: the Web search pill is the "Web search" switch behind the plus; while it is on, a "Web search" chip is in the box
const webOn = async () => String(!!(await p.locator('.tool-chips .tool-chip', { hasText: 'Web search' }).count()));
const pillClick = async () => { await tool(p, 'Web search'); await closeTools(p); };
const compareClick = async () => {
  if (await p.locator('.tool-chips .tool-chip', { hasText: /^Compare/ }).count()) { await p.getByRole('button', { name: 'Turn off Compare' }).click(); return; }
  await tool(p, 'Compare models');
  await p.locator('.tools [role=menuitemradio]').filter({ hasNotText: /^Off$/ }).first().click();
  await closeTools(p);
};
const idle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
const fits = async (what) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${what}: page wider than the screen`);
const ask = async (t) => { const n = await p.locator('.user-text').count(); await box.fill(t); await p.locator('.send').click(); await p.locator('.user-text').nth(n).waitFor(); await idle(); };

// The first model has no web search: r0 says so and offers one that has.
await pillClick();
const other = p.locator('.search-else');
await other.waitFor();
assert.match(await other.innerText(), /has no web search/);
p.setDefaultTimeout(15000);
await other.getByRole('button', { name: /^Use / }).click({ timeout: 30000 });
await p.locator('.search-on').waitFor();
assert.equal(await webOn(), 'true');
assert.match(await p.locator('.search-on').innerText(), /search company, Exa/);
await fits('notice');
await p.screenshot({ path: `${out}/60-websearch-notice.png`, caret: 'initial' });

// A search: 1 + 3 credits in the demo; the filtered words are shown, never the filtered address as sent.
const c0 = await credits();
await ask('Weather in Lisbon');
const rec = p.locator('.search-rec').last();
assert.match(await rec.innerText(), /These words left the enclave/);
assert.match(await rec.locator('q').innerText(), /^Weather in Lisbon$/);
assert.match(await rec.innerText(), /filter for personal data shortened it/);
assert.ok(!(await p.locator('body').innerText()).includes('tinfoil-event'));
await p.waitForFunction((n) => Number(document.querySelector('.acct-row').getAttribute('data-credits').match(/\d+/)[0]) === n, c0 - 4, { timeout: 10000 });
assert.equal(await webOn(), 'false', 'on for one message only');
await rec.locator('summary').click();
await fits('record');
await p.screenshot({ path: `${out}/61-websearch-answer.png`, caret: 'initial' });
await rec.locator('.search-src button').first().click();
await p.getByText('Open this link?').waitFor();
assert.match(await p.locator('.link-check').innerText(), /news\.example/);
await p.keyboard.press('Escape');

// The record survives a reload (encrypted vault).
await p.reload();
await p.locator('.hist').first().waitFor({ state: 'attached', timeout: 30000 });
if (!(await p.locator('.search-rec').count())) { await p.getByRole('button', { name: 'Menu', exact: true }).click(); await p.locator('.hist').first().click(); }
await p.locator('.search-rec q').first().waitFor({ timeout: 20000 });

// The model does not search: that part comes back.
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
const c1 = await credits();
// After the reload r0 may answer this model at the other provider again (same weights, checked first): then it offers the switch.
const turnOn = async () => {
  await pillClick();
  await p.locator('.search-on, .search-else').first().waitFor();
  const offered = await p.locator('.search-else').count();
  if (offered) await p.locator('.search-else').getByRole('button', { name: /^Use / }).click();
  await p.locator('.search-on').waitFor();
  console.log(`after the reload: ${offered ? 'offered the provider with search' : 'search on at once'}`);
};
await turnOn();
await ask('#nosearch hello');
await p.getByText('answered without searching the web').waitFor();
await p.waitForFunction((n) => Number(document.querySelector('.acct-row').getAttribute('data-credits').match(/\d+/)[0]) === n, c1 - 1, { timeout: 30000 });

// Web search and Compare exclude each other; a plain message has no record.
await turnOn(); await compareClick();
assert.equal(await webOn(), 'false');
await compareClick();
const n = await p.locator('.search-rec').count();
await ask('plain question');
assert.equal(await p.locator('.search-rec').count(), n);
assert.deepEqual(errors, []);
console.log('websearch ok');
await b.close();
