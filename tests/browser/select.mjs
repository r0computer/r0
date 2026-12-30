// U-select: no native <select> anywhere in the app; the app's own dropdown opens a listbox with the app's colours
// (no blue), the chosen item in white (APP-look: green only for checks); arrow keys, Home/End, Enter, Escape and type-ahead work; a press outside
// closes it without changing the value; on phones it is a bottom sheet with Close, and the scrim closes it.
// Covers Settings > Text size (APP-look: the persona picker it used to check is now a page behind the plus) and the
// Wallet sheet's network list.
// usage: node tests/browser/select.mjs <app url> <out dir>   (R0_DEVICE=iphone for the phone layout, any browser)
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
import { tool } from './_look.mjs';

const url = process.argv[2]; const out = process.argv[3] ?? '/tmp/r0-select';
if (!url) { console.error('usage: select.mjs <app url> <out dir>'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
const phone = process.env.R0_DEVICE === 'iphone';
const tag = `${browserName}-${phone ? 'phone' : 'desktop'}`;
const bad = [], done = [];
const check = (ok, what) => (ok ? done : bad).push(what);
const b = await chromium.launch();
const p = await b.newPage(phone ? {} : { viewport: { width: 1280, height: 800 } });
p.setDefaultTimeout(10000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('textarea').waitFor({ timeout: 30000 });
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
const shot = (n) => p.screenshot({ path: `${out}/${tag}-${n}.png`, caret: 'initial' });
const pop = p.locator('.sel-pop');
const value = (sel) => p.locator(`${sel} .sel-value`).innerText();

const noNative = async (where) => check(await p.locator('select').count() === 0, `${where}: no native <select>`);

await noNative('chat screen');
// APP-look: the persona picker is no longer a dropdown on the empty chat (it is a page behind the plus), so the
// dropdown's behaviour is checked on Settings > Text size, the same component (Select.tsx), inside a sheet.
// APP-look: Text size is a row of Settings; its dropdown stands on the row's page (the dialog is named after the page)
const settings = await settingsPage(p, 'Text size');
await noNative('settings');
const btn = settings.locator('.sel-btn').filter({ hasText: /Standard|Large/ }).first();
const tsValue = () => btn.locator('.sel-value').innerText();
const focusedIsBtn = () => btn.evaluate((e) => document.activeElement === e);
check(/^Text size: Standard$/.test(await btn.getAttribute('aria-label') ?? ''), 'button names the field and its value: ' + await btn.getAttribute('aria-label'));
check((await p.getByLabel('Text size').count()) >= 1, 'the visible label still labels it');

// mouse / tap
await btn.click();
await pop.waitFor();
check(await pop.evaluate((e) => e.classList.contains('sheet')) === phone, `opens as ${phone ? 'a bottom sheet' : 'a popover'}`);
const opts = (await p.locator('.sel-pop [role="option"]').allInnerTexts()).map((t) => t.trim());
check(opts.join(',') === 'Standard,Large,Larger', 'text size options listed: ' + opts.join(', '));
check((await p.locator('.sel-pop [role="option"][aria-selected="true"]').innerText()).trim() === 'Standard', 'current value is marked selected');
const colours = await p.evaluate(() => {
  const all = [...document.querySelectorAll('.sel-pop, .sel-pop *')].flatMap((e) => { const c = getComputedStyle(e); return [c.color, c.backgroundColor, c.borderTopColor]; });
  const sel = getComputedStyle(document.querySelector('.sel-pop [aria-selected="true"]')).color;
  return { blue: all.filter((c) => { const m = c.match(/\d+(\.\d+)?/g); if (!m) return false; const [r, g, bl] = m.map(Number); return bl > 150 && bl > r + 60 && bl > g + 40; }), sel };
});
check(!colours.blue.length, 'no blue in the list: ' + colours.blue.join(' '));
// APP-look rule 1: green only means "checked on this device"; the chosen item is marked in the strong text colour
check(/255, 255, 255/.test(colours.sel), 'selected item in white, not green: ' + colours.sel);
const box = await pop.boundingBox(); const vp = p.viewportSize();
check(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width + 0.5 && box.y + box.height <= vp.height + 0.5, 'list inside the screen ' + JSON.stringify(box));
await shot('select-open');
await p.locator('.sel-pop [role="option"]', { hasText: /^Large$/ }).click();
await pop.waitFor({ state: 'detached' });
check(await tsValue() === 'Large', 'tap picks Large');
check(await focusedIsBtn(), 'focus back on the button after picking');

// outside press closes without changing (on the sheet's title, outside the list)
await btn.click(); await pop.waitFor();
if (phone) await p.mouse.click(vp.width / 2, 40); else await settings.locator('.sheet-title').click();
await pop.waitFor({ state: 'detached' });
check(await tsValue() === 'Large', 'outside press closes and keeps the value');

// keyboard: Escape keeps, arrows + Enter pick, Home/End, type-ahead
await btn.focus(); await p.keyboard.press('ArrowDown'); await pop.waitFor();
check(await p.evaluate(() => document.activeElement?.getAttribute('role') === 'listbox'), 'keyboard opens and focuses the list');
await p.keyboard.press('Escape'); await pop.waitFor({ state: 'detached' });
check(await tsValue() === 'Large' && await focusedIsBtn(), 'Escape closes, keeps the value, focus back');
check(await settings.count() === 1, 'Escape did not close anything else (the Settings sheet stays)'); // APP-look: the Settings sheet, on its Text size page
await btn.focus(); await p.keyboard.press('Enter'); await pop.waitFor();
await p.keyboard.press('Home'); await p.keyboard.press('Enter'); await pop.waitFor({ state: 'detached' });
check(await tsValue() === 'Standard', 'Home + Enter picks the first (Standard)');
await btn.focus(); await p.keyboard.press('Space'); await pop.waitFor();
await p.keyboard.press('End');
const last = (await p.locator('.sel-pop [role="option"]').last().innerText()).trim();
await p.keyboard.press('Enter'); await pop.waitFor({ state: 'detached' });
check(await tsValue() === last, 'End + Enter picks the last: ' + last);
await btn.focus(); await p.keyboard.press('ArrowDown'); await pop.waitFor();
await p.keyboard.type('sta'); await p.keyboard.press('Enter'); await pop.waitFor({ state: 'detached' });
check(await tsValue() === 'Standard', 'type-ahead "sta" + Enter picks Standard: ' + await tsValue());
await btn.focus(); await p.keyboard.press('ArrowDown'); await pop.waitFor();
await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowUp'); await p.keyboard.press('ArrowUp');
const hiText = (await p.locator('.sel-pop [role="option"].hi').innerText()).trim();
const active = await p.locator('.sel-pop [role="listbox"]').getAttribute('aria-activedescendant');
check(!!active && (await p.locator(`#${active}`).innerText()).trim() === hiText, 'aria-activedescendant follows the highlight');
if (phone) { await p.locator('.sel-close').click(); await pop.waitFor({ state: 'detached' }); check(true, 'Close closes the sheet'); }
else { await p.keyboard.press('Escape'); await pop.waitFor({ state: 'detached' }); }
if (await tsValue() !== 'Standard') { await btn.click(); await p.locator('.sel-pop [role="option"]', { hasText: /^Standard$/ }).click(); await pop.waitFor({ state: 'detached' }); }
await p.keyboard.press('Escape'); await settings.waitFor({ state: 'detached' });

// compare-with list in the pill row: APP-look moved Compare behind the plus as a page of choices, not a dropdown
if (await p.locator('.cmp-toggle').count()) {
  await p.locator('.cmp-toggle').click();
  const c = p.locator('.sel-btn.cmp-select');
  await c.waitFor();
  await noNative('compare on');
  await c.click(); await pop.waitFor();
  const cb = await pop.boundingBox();
  check(cb && cb.y >= 0 && cb.y + cb.height <= vp.height + 0.5, 'compare list fits on screen (opens upward from the bottom row)');
  await shot('compare-open');
  await p.keyboard.press('Escape'); await pop.waitFor({ state: 'detached' });
  await p.locator('.cmp-toggle').click();
}

// the Wallet sheet's network list, inside a sheet: Escape closes only the list
await tool(p, 'Wallet'); // APP-look: Wallet is behind the plus
await p.locator('.sheet').waitFor();
const tabTx = p.getByRole('button', { name: 'A transaction or signature', exact: true }); // APP-look: a row of the Wallet sheet
await tabTx.click(); // waits for the wallet tools, which load when the sheet opens (NIGHT-1am)
const net = p.locator('#tx-chain');
if (await net.count()) {
  await noNative('wallet sheet');
  await net.click(); await pop.waitFor();
  await p.keyboard.press('Escape'); await pop.waitFor({ state: 'detached' });
  check(await p.locator('.sheet').count() === 1, 'Escape in the list leaves the Wallet sheet open');
  await net.click(); await p.locator('.sel-pop [role="option"]', { hasText: 'Ethereum' }).click(); await pop.waitFor({ state: 'detached' });
  check(await value('#tx-chain') === 'Ethereum', 'network picked: Ethereum');
  await shot('wallet-network');
  if (!phone) {
    // NIGHT-46b: a scroll while the list is open moves the list with its button (it used to close it, so a scroll still
    // settling at the press shut the list at once); it closes once the button is off screen.
    const vp = p.viewportSize(); await p.setViewportSize({ width: vp.width, height: 360 });
    await net.scrollIntoViewIfNeeded(); await p.waitForTimeout(200);
    await net.click(); await pop.waitFor();
    const gap = () => p.evaluate(() => { const b = document.querySelector('#tx-chain').getBoundingClientRect(), q = document.querySelector('.sel-pop')?.getBoundingClientRect(); return q ? Math.round(Math.min(Math.abs(q.top - b.bottom), Math.abs(b.top - q.bottom))) : -1; });
    const moved = await p.evaluate(() => { const s = document.querySelector('#tx-chain').closest('.sheet-body'); const t = s.scrollTop; s.scrollTop = t > 30 ? t - 30 : t + 30; return s.scrollTop !== t; });
    await p.waitForTimeout(250);
    check(moved && await pop.count() === 1, 'a small scroll of the sheet leaves the list open');
    check(Math.abs(await gap() - 4) <= 1, 'the list moved with its button: gap ' + await gap());
    await p.evaluate(() => { const s = document.querySelector('#tx-chain').closest('.sheet-body'); const r = document.querySelector('#tx-chain').getBoundingClientRect(), sr = s.getBoundingClientRect(); s.scrollTop = r.top - sr.top > sr.height / 2 ? s.scrollTop + (r.bottom - sr.top) + 10 : s.scrollTop - (sr.bottom - r.top) - 10; });
    await p.waitForTimeout(250);
    if (await p.evaluate(() => { const r = document.querySelector('#tx-chain').getBoundingClientRect(); const sr = document.querySelector('#tx-chain').closest('.sheet-body').getBoundingClientRect(); return r.bottom <= sr.top || r.top >= sr.bottom; })) check(await pop.count() === 0, 'the list closes once its button is off screen');
    else check(false, 'could not scroll the network button off screen');
    if (await pop.count()) { await p.keyboard.press('Escape'); await pop.waitFor({ state: 'detached' }); }
    await p.setViewportSize(vp);
  }
} else check(false, 'network list not found in the Wallet sheet');

check(!errors.length, 'no page errors ' + errors.join('; '));
await b.close();
console.log(JSON.stringify({ ok: !bad.length, tag, done: done.length, bad }, null, 1));
process.exit(bad.length ? 1 : 0);
