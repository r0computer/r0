// NIGHT-1y (demo stack): Settings > "Install r0". Chromium: no section until the browser offers installing; after its
// beforeinstallprompt the button calls the browser's own install question, and 'appinstalled' shows it as installed.
// WebKit with R0_DEVICE=iphone: the Add to Home Screen steps. Usage: node tests/browser/installapp.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import { acctItem } from './_acct.mjs';
// APP-look: Settings shows rows; "Install r0" is a row (under App) only when installing is possible, its page holds
// today's section
const installRow = () => p.getByRole('dialog').last().locator('.srow').filter({ hasText: /^\s*Install r0\s*$/ });
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const iphone = process.env.R0_DEVICE === 'iphone';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
const settings = async () => { await p.getByRole('button', { name: 'Menu', exact: true }).click(); await acctItem(p, 'Settings'); await p.getByRole('dialog').last().getByRole('heading', { name: 'Settings', exact: true }).waitFor(); };
await settings();
if (iphone) {
  await installRow().click();
  await p.getByRole('heading', { name: 'Install r0' }).first().waitFor();
  await p.getByText(/In Safari, tap Share, then Add to Home Screen\./).waitFor();
} else {
  assert.equal(await p.getByRole('heading', { name: 'Install r0' }).count(), 0, 'Install shown before the browser offered it');
  assert.equal(await installRow().count(), 0, 'Install row shown before the browser offered it');
  await p.evaluate(() => { const e = new Event('beforeinstallprompt', { cancelable: true }); window.__prompted = 0; e.prompt = async () => { window.__prompted++; }; e.userChoice = Promise.resolve({ outcome: 'accepted' }); window.dispatchEvent(e); });
  await installRow().click();
  const btn = p.getByRole('button', { name: 'Install r0 on this device' });
  await btn.waitFor();
  await btn.click();
  await p.getByRole('status').filter({ hasText: 'Installed. Open r0 from its icon from now on.' }).waitFor();
  assert.equal(await p.evaluate(() => window.__prompted), 1);
  assert.equal(await btn.count(), 0, 'button stays after the prompt was used');
  await p.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await p.getByText('r0 runs as an installed app on this device.').waitFor();
}
assert.deepEqual(errors, []);
await b.close();
console.log(`installapp: all passed (${browserName}${iphone ? ', iphone' : ''})`);
