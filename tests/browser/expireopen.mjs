// E2E (demo stack), U-expireopen: a disappearing chat whose time is over must close at once when a phone wakes the tab
// (before: up to a minute later, at the next timer; the part that fails on the old code). Also kept as a regression
// check: the chat open in two tabs closes in both when one tab deletes it.
// Usage: node tests/browser/expireopen.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTtl } from './_ttl.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-expireopen';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const watch = (p) => { p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); p.on('pageerror', (e) => errors.push(String(e))); p.on('dialog', (d) => d.accept()); return p; };
const ready = (p) => p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
const ctx = await b.newContext({ viewport: { width: 1100, height: 760 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
ctx.setDefaultTimeout(10000);
const shown = (p) => p.locator('.user-text').filter({ hasText: 'lighthouse keeper' }).count();
const listed = (p) => p.locator('.hrow .hist').filter({ hasText: 'lighthouse keeper' }).count();
try {
  const A = watch(await ctx.newPage());
  await A.clock.install();
  await A.goto(url);
  await A.getByText('Skip intro').click();
  await A.getByText('Start without a lock').click();
  await ready(A);
  await setTtl(A, '1h');
  await A.locator('.composer textarea').fill('the lighthouse keeper');
  await A.locator('.send').click();
  await A.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  await A.locator('.send:not(.stop)').waitFor({ timeout: 30000 });

  const B = watch(await ctx.newPage());
  await B.clock.install();
  await B.goto(url); await ready(B);
  await B.locator('.hrow .hist').filter({ hasText: 'lighthouse keeper' }).first().click();
  await B.locator('.user-text').first().waitFor();
  assert.equal(await shown(B), 1);

  // the hour passes; tab A's minute timer deletes the chat first
  await A.clock.fastForward('01:01:00');
  await A.waitForFunction(() => !document.querySelector('.user-text'), null, { timeout: 10000 });
  assert.equal(await listed(A), 0, 'tab A still lists the expired chat');
  // tab B: its own sweep now finds nothing, but the chat must still close
  await B.clock.fastForward('01:01:00');
  await B.waitForFunction(() => ![...document.querySelectorAll('.user-text')].some((e) => e.textContent.includes('lighthouse')), null, { timeout: 10000 })
    .catch(() => { throw new Error('tab B still shows the expired chat after its minute timer'); });
  assert.equal(await listed(B), 0, 'tab B still lists the expired chat');
  await B.screenshot({ path: `${out}/expireopen-b.png`, caret: 'initial' });

  // a tab coming back from the background: open a second disappearing chat, move the clock without running timers
  // (a frozen phone tab), then show the tab again
  // (a fresh tab: after a clock jump the app's enclave check refuses new messages)
  await A.close(); await B.close();
  const C = watch(await ctx.newPage());
  await C.clock.install();
  await C.goto(url); await ready(C);
  await setTtl(C, '1h');
  await C.locator('.composer textarea').fill('the second lighthouse keeper');
  await C.locator('.send').click();
  await C.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  await C.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
  await C.waitForTimeout(500);
  await C.clock.setSystemTime(Date.now() + 2 * 3600_000 + 120_000); // jumps past the end without running any timer
  await C.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await C.waitForFunction(() => !document.querySelector('.user-text'), null, { timeout: 1500 })
    .catch(() => { throw new Error('the tab shown again still shows the expired chat'); });
  const bad = errors.filter((e) => !/Failed to load resource|net::ERR/.test(e));
  assert.deepEqual(bad, []);
  console.log('PASS expireopen');
} finally { await b.close(); }
