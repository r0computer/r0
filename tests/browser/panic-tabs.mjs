// E2E (demo stack), review 105a: a panic wipe in one tab erases the others too. A second open tab, unlocked, shows the
// erased screen at once, and the vault database is really deleted (the open tab does not block the deletion).
// Usage: node tests/browser/panic-tabs.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {  } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-panic-tabs';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
const open = async () => { const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(String(e))); await p.goto(url); return p; };
const r = {};

const a = await open();
await a.getByText('Skip intro').click();
await a.getByText('Start without a lock').click();
await a.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await a.locator('textarea').fill('hello from tab A');
await a.keyboard.press('Enter');
await a.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });

// a second tab of the same browser, unlocked with the same device key
const bTab = await open();
await bTab.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).or(bTab.getByRole('button', { name: /Unlock/ })).first().waitFor({ timeout: 30000 });
// a device-key vault may unlock by itself; click Unlock only if it stays on screen
await bTab.getByRole('button', { name: /Unlock/ }).first().click({ timeout: 3000 }).catch(() => {});
await bTab.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await bTab.locator('.history .hist', { hasText: 'hello from tab A' }).first().waitFor({ timeout: 10000 });
r.secondTab = 'unlocked, sees the chat';

// panic in tab A
await a.bringToFront();
await a.locator('.msgs').click({ position: { x: 5, y: 5 } });
await a.keyboard.press('Control+Shift+X');
await a.getByRole('menuitem', { name: 'Press again to erase everything' }).first().waitFor();
const t0 = Date.now();
await a.keyboard.press('Control+Shift+X');
await a.getByText('Erased.').waitFor({ timeout: 10000 });
r.panicMs = Date.now() - t0;
assert.ok(r.panicMs < 4500, `the deletion waited for the other tab: ${r.panicMs} ms`);

// tab B is erased too
await bTab.getByText('Erased.').waitFor({ timeout: 5000 });
await bTab.getByText('The erase was started in another r0 tab').waitFor();
await bTab.screenshot({ path: `${out}/panic-other-tab-desktop.png` });
const dbs = await bTab.evaluate(async () => ((await indexedDB.databases?.()) ?? []).map((d) => d.name));
assert.ok(!dbs.includes('r0-vault'), 'vault database still exists: ' + dbs.join(','));
await bTab.waitForTimeout(2500); // review 106: nothing in the other tab writes r0's settings back
const left = await bTab.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('r0-')));
assert.deepEqual(left, [], 'settings written back: ' + left.join(','));
r.otherTab = 'erased screen, vault gone, no settings left';

// item 107: a tab that missed the message (no BroadcastChannel here, like a frozen or cached tab) finds out when it
// is shown again
{
  const c2 = await b.newContext({ viewport: { width: 1280, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await c2.addInitScript(() => { delete window.BroadcastChannel; });
  const x = await c2.newPage(); x.on('pageerror', (e) => errors.push(String(e)));
  await x.goto(url);
  await x.getByText('Skip intro').click();
  await x.getByText('Start without a lock').click();
  await x.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const y = await c2.newPage(); y.on('pageerror', (e) => errors.push(String(e)));
  await y.goto(url);
  await y.getByRole('button', { name: /Unlock/ }).first().click({ timeout: 3000 }).catch(() => {});
  await y.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await x.bringToFront();
  await x.locator('.msgs').click({ position: { x: 5, y: 5 } });
  await x.keyboard.press('Control+Shift+X');
  await x.getByRole('menuitem', { name: 'Press again to erase everything' }).first().waitFor();
  await x.keyboard.press('Control+Shift+X');
  await x.getByText('Erased.').waitFor({ timeout: 10000 });
  // review 110: even without the message the tab learns of the deletion from its database connection (versionchange
  // with no new version); if not yet, being shown again makes it check
  r.missedMessageBeforeShown = (await y.getByText('Erased.').count()) ? 'already erased (database deletion seen)' : 'not yet';
  await y.bringToFront();
  await y.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await y.getByText('The erase was started in another r0 tab').waitFor({ timeout: 5000 });
  const dbs = await y.evaluate(async () => ((await indexedDB.databases?.()) ?? []).map((d) => d.name));
  assert.ok(!dbs.includes('r0-vault'), 'the check re-created the vault database');
  r.missedMessage = 'erased screen when shown again, no database re-created';
  await c2.close();
}

// mobile screenshot of the other-tab screen
const m = await ctx.newPage();
await m.setViewportSize({ width: 390, height: 844 });
await m.goto(url);
await m.getByText('Skip intro').click();
await m.getByText('Start without a lock').click();
await m.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await m.evaluate(() => { const c = new BroadcastChannel('r0-panic'); c.postMessage({ t: 'panic', from: 'test' }); c.close(); });
await m.getByText('The erase was started in another r0 tab').waitFor({ timeout: 5000 });
await m.screenshot({ path: `${out}/panic-other-tab-mobile.png` });
assert.equal(await m.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'horizontal overflow');

assert.deepEqual(errors.filter((e) => !/vault erased|sync stopped/.test(e)), []);
r.errors = [];
console.log(JSON.stringify(r, null, 1));
await b.close();
