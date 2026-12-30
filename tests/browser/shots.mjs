// Screenshots of every app screen (mobile and desktop) against a running demo build, plus a console-error check.
// Usage: node tests/browser/shots.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { everyCheck } from './_acct.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
import { showChecks, moreAction } from './_look.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-shots';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [], wide = [];
const sizes = process.env.R0_SHOT_SIZES ? JSON.parse(process.env.R0_SHOT_SIZES) : { mobile: { width: 390, height: 844 }, desktop: { width: 1280, height: 820 } };
for (const [size, viewport] of Object.entries(sizes)) {
  // Distinct test client IP per context so each gets its own free-credit quota (gateway trusts X-Forwarded-For from the proxy).
  const ctx = await b.newContext({ viewport, acceptDownloads: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  // R0_SHOT_TEXTSIZE=130: the Settings text size (115 Large, 130 Larger) before the first load
  if (process.env.R0_SHOT_TEXTSIZE) await ctx.addInitScript((v) => { try { localStorage.setItem('r0-textsize', v); } catch {} }, process.env.R0_SHOT_TEXTSIZE);
  const p = await ctx.newPage();
  // R0_SHOT_FORCED=1: Windows High Contrast (forced colors); Chromium repaints with the system palette
  if (process.env.R0_SHOT_FORCED) await p.emulateMedia({ forcedColors: 'active' });
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${size}: ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`${size}: ${e}`));
  const shot = async (name) => {
    await p.waitForTimeout(250); await p.screenshot({ path: `${out}/${name}-${size}.png`, caret: 'initial' });
    // a page wider than the screen scrolls sideways: every shot is checked
    const extra = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (extra > 0) wide.push(`${name}-${size}: ${extra} px wider than the screen`);
    // a button running into the edge of the screen (inside the page's own padding, so the width check above misses it)
    const edge = await p.evaluate(() => [...document.querySelectorAll('.btn')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.bottom > 0 && r.top < innerHeight && r.right > 4 && r.left < innerWidth - 4 && getComputedStyle(e).visibility !== 'hidden' && (r.right > innerWidth - 4 || r.left < 4); }).map((e) => e.textContent.trim().slice(0, 30)));
    if (edge.length) wide.push(`${name}-${size}: at the screen edge: ${edge.join(', ')}`);
  };
  await p.goto(url);
  await p.getByText('Skip intro').waitFor();
  await p.evaluate(() => document.fonts.ready);
  for (const n of [1, 2, 3]) { await p.getByText(`Step ${n} of 3`).waitFor(); await shot(`00-intro-${n}`); if (n < 3) await p.getByRole('button', { name: 'Next' }).click(); }
  await p.getByRole('button', { name: 'Start', exact: true }).click();
  await p.getByText('Start without a lock').waitFor();
  await shot('01-setup');
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly|Not verified/ }).waitFor({ timeout: 30000 });
  await shot('02-chat-empty');
  await p.locator('.model-btn').click(); await p.locator('.picker-opt').first().filter({ hasNotText: 'Checking' }).waitFor({ timeout: 30000 }); await shot('02b-model-picker'); await p.keyboard.press('Escape');
  await p.locator('textarea').fill('Show formatting: explain what an enclave is.');
  await p.locator('.send').click();
  await p.locator('.meta').first().waitFor({ timeout: 30000 });
  await shot('03-chat-answer');
  await p.locator(".msg.assistant .codeblock").last().scrollIntoViewIfNeeded(); await shot("03c-markdown");
  await showChecks(p, p.locator('.msg.assistant').first()); // APP-look: Show checks is in the answer's More menu
  await p.locator('.vpanel .vrows li').filter({ hasText: 'Receipt' }).filter({ hasNotText: 'Checking' }).first().waitFor({ timeout: 15000 });
  await p.locator('.vpanel').scrollIntoViewIfNeeded();
  await shot('03b-answer-checks');
  await p.locator('.msg.assistant').first().locator('.answer-more').scrollIntoViewIfNeeded();
  await moreAction(p, /Hide checks/, p.locator('.msg.assistant').first()); await p.locator('.vpanel').waitFor({ state: 'detached' }); // APP-look: More > Hide checks
  await p.locator('.badge').click(); await everyCheck(p); await p.getByText('Re-verify now').waitFor();
  await shot('04-verify-sheet'); await p.keyboard.press('Escape');
  const receiptBtn = p.locator('.meta button.link').first();
  if (await receiptBtn.count()) { await receiptBtn.click(); await shot('05-receipt'); await p.keyboard.press('Escape'); }
  if (viewport.width < 700) { await p.getByLabel('Menu', { exact: true }).click(); await shot('06-drawer'); }
  await p.locator('.acct-row').click(); await shot('06b-account-menu'); await p.keyboard.press('Escape');
  await acctItem(p, /^Credits/); await shot('07-credits'); await p.keyboard.press('Escape');
  if (viewport.width < 700) await p.getByLabel('Menu', { exact: true }).click();
  await acctItem(p, 'Settings'); await shot('08-settings'); await p.keyboard.press('Escape');
  await p.goto(url + '#/how'); await shot('09-how');
  await p.goto(url + '#/verify'); await shot('10-verify-page');
  await ctx.close();
}
await b.close();
console.log(JSON.stringify({ out, files: fs.readdirSync(out).length, errors, wide }, null, 1));
if (errors.length || wide.length) process.exit(1);
