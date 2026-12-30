// E2E (demo stack with R0_DEMO_SECOND_PROVIDER=1): the Quick setting. Hidden for a model without it, sent with every
// message while it is on, kept after a reload, off again; 390 px layout.
// Usage: node tests/browser/quick.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { openTools, closeTools, tool } from './_look.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { waitCredits } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/', out = process.argv[3] ?? '/tmp/r0-quick';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch(), errors = [];
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await waitCredits(p, { min: 5 }, 30000);
const box = p.locator('textarea').first();
// APP-look: the Quick toggle is the "Quick answers" switch behind the plus (on: a "Quick" chip in the box)
const quickState = async () => { const t = await openTools(p); const sw = t.locator('[role=switch]').filter({ hasText: /^Quick answers/ }); const v = (await sw.count()) ? await sw.getAttribute('aria-checked') : null; await closeTools(p); return v; };
const quickClick = async () => { const t = await openTools(p); await t.locator('[role=switch]').filter({ hasText: /^Quick answers/ }).click(); await closeTools(p); };
const ask = async (t) => {
  const n = await p.locator('.user-text').count();
  await box.fill(t); await p.locator('.send').click(); await p.locator('.user-text').nth(n).waitFor(); await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  return p.locator('.msg.assistant, .assistant').last().innerText();
};
assert.equal(await quickState(), null, 'the first model lists no levels');
// The web search offer is the shortest way to the second provider's model.
await tool(p, 'Web search');
await p.locator('.search-else').getByRole('button', { name: /^Use / }).click({ timeout: 30000 });
await p.locator('.search-on').waitFor();
await p.getByRole('button', { name: 'Turn off web search' }).click();
p.setDefaultTimeout(15000);
await p.waitForFunction(() => !document.querySelector('.search-on'));
assert.equal(await quickState(), 'false');
assert.doesNotMatch(await ask('First question'), /thinking:/);
await quickClick();
assert.equal(await quickState(), 'true');
await p.locator('.tool-chip', { hasText: 'Quick' }).waitFor();
assert.match(await ask('Second question'), /thinking: low/);
assert.match(await ask('Third question'), /thinking: low/, 'stays on');
assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page wider than the screen');
await p.screenshot({ path: `${out}/62-quick.png`, caret: 'initial' });
assert.equal(await p.evaluate(() => localStorage.getItem('r0-quick')), '1');
await quickClick();
assert.equal(await p.locator('.tool-chip', { hasText: 'Quick' }).count(), 0);
assert.doesNotMatch(await ask('Fourth question'), /thinking:/);
assert.equal(await p.evaluate(() => localStorage.getItem('r0-quick')), null);
assert.deepEqual(errors, []);
console.log('ok');
await b.close();
