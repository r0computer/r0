// APP-look: screenshots of the chat screens (empty chat, chat, plus, menu, receipt) on phone and desktop.
// Usage: node tests/browser/lookshots.mjs <appUrl> <outDir> [--send]
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2], out = process.argv[3];
const send = process.argv.includes('--send');
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
for (const [size, viewport] of Object.entries({ phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } })) {
  const ctx = await b.newContext({ viewport, deviceScaleFactor: size === 'phone' ? 2 : 1, hasTouch: size === 'phone', isMobile: size === 'phone', extraHTTPHeaders: url.includes('127.0.0.1') ? { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } : {} });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${size}: ${e}`));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${size}: ${m.text()}`); });
  const shot = async (n) => { await p.waitForTimeout(400); await p.screenshot({ path: `${out}/${n}-${size}.png`, caret: 'initial' }); };
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.empty').waitFor({ timeout: 30000 });
  await p.waitForFunction(() => !document.querySelector('.bigline.k-check'), null, { timeout: 60000 }).catch(() => {});
  await p.evaluate(() => document.fonts.ready);
  await shot('01-empty');
  await p.locator('.plus').click(); await shot('02-tools'); await p.keyboard.press('Escape');
  if (size === 'phone') { await p.getByLabel('Menu', { exact: true }).click(); await shot('03-menu'); await p.keyboard.press('Escape'); await p.waitForTimeout(300); }
  if (send) {
    await p.locator('textarea').fill('My landlord is keeping my whole deposit for cleaning. What do I write back?');
    await p.locator('.send').click();
    await p.locator('.answer-row').first().waitFor({ timeout: 60000 });
    await shot('04-chat');
    await p.locator('.receipt-act').first().click(); await shot('05-receipt'); await p.keyboard.press('Escape');
    await p.locator('.answer-more').first().click(); await shot('06-more'); await p.keyboard.press('Escape');
    await p.locator('.plus').click(); await shot('07-tools-chat'); await p.keyboard.press('Escape');
    if (size === 'phone') { await p.getByLabel('Menu', { exact: true }).click(); await shot('08-menu-chat'); await p.keyboard.press('Escape'); }
  }
  await ctx.close();
}
await b.close();
console.log(errors.length ? 'errors:\n' + errors.join('\n') : 'no page errors');
