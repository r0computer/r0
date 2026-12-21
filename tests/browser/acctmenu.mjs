// U-acctmenu: the side menu shows New chat, search, the chat list and one row pinned at the bottom ("Account · N
// credits"); the row opens the account menu upward (bottom sheet on phones) with the items in order, Panic wipe apart
// with its two-step confirmation, social links last. Keyboard: Enter opens, arrows/Home/End move, Escape closes and
// returns focus. Also: the chat list gets the freed room, and every item still reaches its sheet or page.
// usage: node tests/browser/acctmenu.mjs <app url> <out dir>   (R0_DEVICE=iphone for the phone layout)
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';

const url = process.argv[2]; const out = process.argv[3] ?? '/tmp/r0-acct';
if (!url) { console.error('usage: acctmenu.mjs <app url> <out dir>'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
const phone = process.env.R0_DEVICE === 'iphone';
const tag = `${browserName}-${phone ? 'phone' : 'desktop'}`;
const bad = [], r = { tag };
const b = await chromium.launch();
const p = await b.newPage(phone ? {} : { viewport: { width: 1280, height: 800 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.locator('textarea').waitFor({ timeout: 30000 });
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
const openDrawer = async () => { if (phone && !(await p.locator('.drawer.open').count())) { await p.getByRole('button', { name: 'Menu', exact: true }).click(); await p.waitForTimeout(300); } };
await openDrawer();

// 1. the side menu: no loose links left, one pinned row at the bottom
const loose = await p.locator('.drawer').evaluate((d) => ['Path of a message', 'How it works', 'Verify a receipt', 'Verify this app', 'Status', 'Check the chain', 'Settings', 'Panic wipe']
  .filter((t) => [...d.querySelectorAll('a, button')].some((e) => e.textContent.trim() === t && e.getClientRects().length)));
if (loose.length) bad.push('links still loose in the side menu: ' + loose.join(', '));
const rowBox = await p.locator('.acct-row').boundingBox(), drawerBox = await p.locator('.drawer').boundingBox();
if (!rowBox || drawerBox.y + drawerBox.height - (rowBox.y + rowBox.height) > 30) bad.push('account row is not pinned at the bottom');
const rowText = (await p.locator('.acct-row').innerText()).replace(/\s+/g, ' ').trim();
if (!/^Account · \d+ credits?$/.test(rowText)) bad.push(`row text "${rowText}"`);
const listBox = await p.locator('.history-wrap').boundingBox();
r.listShare = Math.round(100 * listBox.height / drawerBox.height) + '%';
if (listBox.height / drawerBox.height < 0.6) bad.push(`chat list gets only ${r.listShare} of the side menu`);
await p.screenshot({ path: `${out}/u-acctmenu-closed-${tag}.png`, caret: 'initial' }).catch(() => {});

// 2. open with the keyboard; roles, order, focus
await p.locator('.acct-row').focus();
await p.keyboard.press('Enter');
await p.locator('.acct-menu').waitFor();
if ((await p.locator('.acct-row').getAttribute('aria-expanded')) !== 'true') bad.push('aria-expanded not true');
const names = await p.locator('.acct-menu [role="menuitem"]').evaluateAll((els) => els.filter((e) => e.getClientRects().length).map((e) => e.getAttribute('aria-label') || e.textContent.replace(/\s+/g, ' ').trim()));
const want = ['Account', /^Credits \d+ credits?$/, 'Settings', ...(phone ? [] : ['Keyboard shortcuts']), 'Path of a message', 'How it works', 'Verify a receipt', 'Verify this app', 'Status', 'Check the chain', 'Build with r0', 'Panic wipe', 'r0 on GitHub', 'r0 on X', 'r0 on Telegram', '$R0, coming soon', ...(phone ? ['Close'] : [])];
if (names.length !== want.length || !want.every((w, i) => (w instanceof RegExp ? w.test(names[i]) : names[i] === w))) bad.push('items: ' + JSON.stringify(names));
r.items = names.length;
if ((await p.locator('.acct-menu [role="separator"]').count()) !== 3) bad.push('expected 3 separators');
const focused = () => p.evaluate(() => document.activeElement?.textContent?.replace(/\s+/g, ' ').trim() || document.activeElement?.getAttribute('aria-label'));
if ((await focused()) !== 'Account') bad.push('focus did not move to the first item: ' + await focused());
await p.keyboard.press('End'); if (phone ? (await focused()) !== 'Close' : (await focused()) !== '$R0') bad.push('End: ' + await focused());
await p.keyboard.press('Home'); await p.keyboard.press('ArrowDown'); if (!/^Credits/.test(await focused())) bad.push('ArrowDown: ' + await focused());
await p.keyboard.press('ArrowUp'); await p.keyboard.press('ArrowUp'); if (phone ? (await focused()) !== 'Close' : (await focused()) !== '$R0') bad.push('ArrowUp wraps: ' + await focused());
// opens upward (desktop) / bottom sheet (phone)
const mb = await p.locator('.acct-menu').boundingBox(), rb = await p.locator('.acct-row').boundingBox();
const vp = p.viewportSize();
if (phone) { if (Math.abs(mb.y + mb.height - vp.height) > 2 || mb.width < vp.width - 1) bad.push('phone: not a bottom sheet'); }
else if (mb.y + mb.height > rb.y + 1) bad.push('desktop: menu does not open upward');
if (mb.y < 0) bad.push('menu runs off the top');
await p.screenshot({ path: `${out}/u-acctmenu-open-${tag}.png`, caret: 'initial' }).catch(() => {});
await p.keyboard.press('Escape');
await p.waitForTimeout(250);
if (await p.locator('.acct-menu').count()) bad.push('Escape did not close');
if (!(await p.evaluate(() => document.activeElement?.classList.contains('acct-row')))) bad.push('focus did not return to the row');
if (phone && !(await p.locator('.drawer.open').count())) bad.push('Escape closed the side menu too');

// 3. panic: two steps, the first only arms (menu stays open), then disarms by itself
await p.locator('.acct-row').click(); await p.locator('.acct-menu').waitFor();
await p.locator('.acct-menu').getByRole('menuitem', { name: 'Panic wipe' }).click();
if (!(await p.locator('.acct-menu').getByRole('menuitem', { name: 'Press again to erase everything' }).count())) bad.push('panic did not arm in the menu');
await p.waitForTimeout(4300);
if (!(await p.locator('.acct-menu').getByRole('menuitem', { name: 'Panic wipe' }).count())) bad.push('panic did not disarm after 4 s');
// a tap outside closes (desktop: on the chat area; phones: on the backdrop)
if (phone) await p.locator('.menu-backdrop').click({ position: { x: 200, y: 40 } }); else await p.mouse.click(800, 300);
await p.waitForTimeout(250);
if (await p.locator('.acct-menu').count()) bad.push('tap outside did not close');

// 4. every item still reaches its place
for (const [item, check] of [['Account', () => p.getByRole('dialog', { name: 'Account' }).waitFor({ timeout: 8000 })], [/^Credits/, () => p.getByRole('dialog', { name: 'Credits' }).waitFor({ timeout: 8000 })],
  ['Settings', () => p.getByRole('dialog', { name: 'Settings' }).waitFor({ timeout: 8000 })], ['Status', () => p.getByRole('heading', { name: 'Status', exact: true }).waitFor({ timeout: 15000 })]]) {
  try { await acctItem(p, item); await check(); } catch (e) { bad.push(`${item}: did not open (${String(e).slice(0, 80)})`); }
  await p.keyboard.press('Escape'); if (item === 'Status') await p.goto(url + '#/');
  await p.waitForTimeout(250);
}

if (errors.length) bad.push(...errors.map((e) => 'page error: ' + e));
await b.close();
console.log(JSON.stringify({ ok: !bad.length, ...r, bad }, null, 1));
process.exit(bad.length ? 1 : 0);
