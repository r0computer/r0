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
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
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
// APP-look: the foot holds the credits and "Account" side by side; the Account row still names the credits for a reader
const rowText = (await p.locator('.acct-row').innerText()).replace(/\s+/g, ' ').trim();
const creditText = (await p.locator('.acct-foot .acct-credits').innerText()).replace(/\s+/g, ' ').trim();
if (rowText !== 'Account' || !/^\d+ credits?$/.test(creditText)) bad.push(`row text "${creditText} | ${rowText}"`);
if (!/^Account · \d+ credits?$/.test(await p.locator('.acct-row').getAttribute('aria-label') ?? '')) bad.push('row label: ' + await p.locator('.acct-row').getAttribute('aria-label'));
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
const want = ['Account', /^Credits \d+ credits?$/, 'Settings', 'Check it yourself', 'About r0', 'Panic wipe', 'r0 on GitHub', 'r0 on X', 'r0 on Telegram', '$R0, coming soon', 'Close'];
if (names.length !== want.length || !want.every((w, i) => (w instanceof RegExp ? w.test(names[i]) : names[i] === w))) bad.push('items: ' + JSON.stringify(names));
r.items = names.length;
if ((await p.locator('.acct-menu [role="separator"]').count()) !== 3) bad.push('expected 3 separators');
const focused = () => p.evaluate(() => document.activeElement?.textContent?.replace(/\s+/g, ' ').trim() || document.activeElement?.getAttribute('aria-label'));
if ((await focused()) !== 'Account') bad.push('focus did not move to the first item: ' + await focused());
await p.keyboard.press('End'); if ((await focused()) !== 'Close') bad.push('End: ' + await focused());
await p.keyboard.press('Home'); await p.keyboard.press('ArrowDown'); if (!/^Credits/.test(await focused())) bad.push('ArrowDown: ' + await focused());
await p.keyboard.press('ArrowUp'); await p.keyboard.press('ArrowUp'); if ((await focused()) !== 'Close') bad.push('ArrowUp wraps: ' + await focused());
// opens upward (desktop) / bottom sheet (phone)
const mb = await p.locator('.acct-menu').boundingBox(), rb = await p.locator('.acct-row').boundingBox();
const vp = p.viewportSize();
if (phone) { if (Math.abs(mb.y + mb.height - vp.height) > 2 || mb.width < vp.width - 1) bad.push('phone: not a bottom sheet'); }
else if (mb.y + mb.height > rb.y + 1) bad.push('desktop: menu does not open upward');
if (mb.y < 0) bad.push('menu runs off the top');
await p.screenshot({ path: `${out}/u-acctmenu-open-${tag}.png`, caret: 'initial' }).catch(() => {});
// APP-look four fixes (2): the head of the other sheets (title and X, no Close bar at the bottom); the two rows open
// their pages in the same menu, with a back arrow; nothing of before is gone
if ((await p.locator('.acct-menu .acct-title').innerText()).trim() !== 'Account and help') bad.push('head title');
const xb = await p.locator('.acct-menu .acct-x').boundingBox();
if (!xb || xb.y > mb.y + 60) bad.push('the X is not in the head');
if (await p.locator('.acct-menu .menu-cancel').count()) bad.push('a Close bar is still there');
const subs = { 'Check it yourself': ['Verify a receipt', 'Verify this app', 'Status', 'Check the chain'], 'About r0': ['Path of a message', 'How it works', 'Build with r0', ...(phone ? [] : ['Keyboard shortcuts'])] };
for (const [row, want2] of Object.entries(subs)) {
  await p.locator('.acct-menu').getByRole('menuitem', { name: row }).focus(); await p.keyboard.press('Enter');
  await p.locator('.acct-menu .acct-sub').waitFor();
  const got = await p.locator('.acct-menu .acct-sub [role="menuitem"]').evaluateAll((els) => els.filter((e) => e.getClientRects().length).map((e) => e.textContent.trim()));
  if (JSON.stringify(got.filter((t) => t !== 'Intro')) !== JSON.stringify(want2)) bad.push(`${row}: ${JSON.stringify(got)}`);
  if ((await p.locator('.acct-menu .acct-title').innerText()).trim() !== row) bad.push(`${row}: head title`);
  if ((await focused()) !== want2[0]) bad.push(`${row}: focus on open ${await focused()}`);
  // owner, 30 December: on a phone the back arrow was a grey box over half the width and the title broke into two lines.
  // A small round back arrow, the title on one line beside it, the X at the right (as the other sheets).
  const head = await p.locator('.acct-menu').evaluate((m) => {
    const box = (s) => m.querySelector(s).getBoundingClientRect(), t = m.querySelector('.acct-title');
    const lh = parseFloat(getComputedStyle(t).lineHeight) || parseFloat(getComputedStyle(t).fontSize) * 1.3;
    return { back: box('.acct-back'), title: box('.acct-title'), x: box('.acct-x'), lines: Math.round(t.getBoundingClientRect().height / lh), clipped: t.scrollWidth > t.clientWidth + 1 };
  });
  if (head.back.width > 48 || head.back.height > 48) bad.push(`${row}: back arrow ${Math.round(head.back.width)}x${Math.round(head.back.height)}`);
  if (head.lines !== 1 || head.clipped) bad.push(`${row}: title not on one line (${head.lines} lines${head.clipped ? ', cut' : ''})`);
  if (head.title.left < head.back.right - 1 || Math.abs((head.title.top + head.title.bottom) / 2 - (head.back.top + head.back.bottom) / 2) > 6) bad.push(`${row}: title not beside the back arrow`);
  if (head.x.left < head.title.right - 1 || Math.abs((head.x.top + head.x.bottom) / 2 - (head.back.top + head.back.bottom) / 2) > 8) bad.push(`${row}: the X is not at the right of the head`);
  await p.screenshot({ path: `${out}/u-acctmenu-${row.split(' ')[0].toLowerCase()}-${tag}.png`, caret: 'initial' }).catch(() => {});
  const sb = await p.locator('.acct-menu').boundingBox();
  if (sb.y < 0 || sb.y + sb.height > vp.height + 1) bad.push(`${row}: page runs off the screen`);
  await p.locator('.acct-menu').getByRole('menuitem', { name: 'Back' }).click();
  await p.locator('.acct-menu [data-sub]').first().waitFor();
  if ((await focused()) !== row) bad.push(`${row}: Back did not give focus to the row (${await focused()})`);
}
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
  ['Settings', () => p.getByRole('dialog', { name: 'Settings' }).waitFor({ timeout: 8000 })], ['Status', () => p.getByRole('heading', { name: 'Status', exact: true }).waitFor({ timeout: 15000 })],
  ['How it works', () => p.locator('.page h1').waitFor({ timeout: 15000 })]]) {
  try { await acctItem(p, item); await check(); } catch (e) { bad.push(`${item}: did not open (${String(e).slice(0, 80)})`); }
  await p.keyboard.press('Escape'); if (item === 'Status' || item === 'How it works') await p.goto(url + '#/');
  await p.waitForTimeout(250);
}

if (errors.length) bad.push(...errors.map((e) => 'page error: ' + e));
await b.close();
console.log(JSON.stringify({ ok: !bad.length, ...r, bad }, null, 1));
process.exit(bad.length ? 1 : 0);
