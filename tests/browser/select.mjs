// U-select: no native <select> anywhere in the app; the app's own dropdown opens a listbox with the app's colours
// (no blue), the chosen item in accent green; arrow keys, Home/End, Enter, Escape and type-ahead work; a press outside
// closes it without changing the value; on phones it is a bottom sheet with Close, and the scrim closes it.
// Covers the persona picker on the empty chat screen, the compare-with list and the Wallet sheet's network list.
// usage: node tests/browser/select.mjs <app url> <out dir>   (R0_DEVICE=iphone for the phone layout, any browser)
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';

const url = process.argv[2]; const out = process.argv[3] ?? '/tmp/r0-select';
if (!url) { console.error('usage: select.mjs <app url> <out dir>'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
const phone = process.env.R0_DEVICE === 'iphone';
const tag = `${browserName}-${phone ? 'phone' : 'desktop'}`;
const bad = [], done = [];
const check = (ok, what) => (ok ? done : bad).push(what);
const b = await chromium.launch();
const p = await b.newPage(phone ? {} : { viewport: { width: 1280, height: 800 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.locator('textarea').waitFor({ timeout: 30000 });
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
const shot = (n) => p.screenshot({ path: `${out}/${tag}-${n}.png`, caret: 'initial' });
const pop = p.locator('.sel-pop');
const value = (sel) => p.locator(`${sel} .sel-value`).innerText();
const noNative = async (where) => check(await p.locator('select').count() === 0, `${where}: no native <select>`);

await noNative('chat screen');
const btn = p.locator('#persona-sel');
check(/^Persona: None$/.test(await btn.getAttribute('aria-label') ?? ''), 'button names the field and its value: ' + await btn.getAttribute('aria-label'));
check((await p.getByLabel('Persona').count()) >= 1, 'the visible label still labels it');

// mouse / tap
await btn.click();
await pop.waitFor();
check(await pop.evaluate((e) => e.classList.contains('sheet')) === phone, `opens as ${phone ? 'a bottom sheet' : 'a popover'}`);
const opts = (await p.locator('.sel-pop [role="option"]').allInnerTexts()).map((t) => t.trim());
check(opts[0] === 'None' && opts.includes('Concise'), 'persona options listed: ' + opts.join(', '));
check((await p.locator('.sel-pop [role="option"][aria-selected="true"]').innerText()).trim() === 'None', 'current value is marked selected');
const colours = await p.evaluate(() => {
  const all = [...document.querySelectorAll('.sel-pop, .sel-pop *')].flatMap((e) => { const c = getComputedStyle(e); return [c.color, c.backgroundColor, c.borderTopColor]; });
  const sel = getComputedStyle(document.querySelector('.sel-pop [aria-selected="true"]')).color;
  return { blue: all.filter((c) => { const m = c.match(/\d+(\.\d+)?/g); if (!m) return false; const [r, g, bl] = m.map(Number); return bl > 150 && bl > r + 60 && bl > g + 40; }), sel };
});
check(!colours.blue.length, 'no blue in the list: ' + colours.blue.join(' '));
check(/47, 174, 106/.test(colours.sel), 'selected item in accent green: ' + colours.sel);
const box = await pop.boundingBox(); const vp = p.viewportSize();
check(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width + 0.5 && box.y + box.height <= vp.height + 0.5, 'list inside the screen ' + JSON.stringify(box));
await shot('persona-open');
await p.locator('.sel-pop [role="option"]', { hasText: 'Concise' }).click();
await pop.waitFor({ state: 'detached' });
check(await value('#persona-sel') === 'Concise', 'tap picks Concise');
check(await p.evaluate(() => document.activeElement?.id === 'persona-sel'), 'focus back on the button after picking');

// outside press closes without changing
await btn.click(); await pop.waitFor();
if (phone) await p.mouse.click(vp.width / 2, 120); else await p.mouse.click(vp.width - 40, 300);
await pop.waitFor({ state: 'detached' });
check(await value('#persona-sel') === 'Concise', 'outside press closes and keeps the value');

// keyboard: Escape keeps, arrows + Enter pick, Home/End, type-ahead
await btn.focus(); await p.keyboard.press('ArrowDown'); await pop.waitFor();
check(await p.evaluate(() => document.activeElement?.getAttribute('role') === 'listbox'), 'keyboard opens and focuses the list');
await p.keyboard.press('Escape'); await pop.waitFor({ state: 'detached' });
check(await value('#persona-sel') === 'Concise' && await p.evaluate(() => document.activeElement?.id === 'persona-sel'), 'Escape closes, keeps the value, focus back');
check(await p.locator('.sheet-bg').count() === 0, 'Escape did not close anything else');
await btn.focus(); await p.keyboard.press('Enter'); await pop.waitFor();
await p.keyboard.press('Home'); await p.keyboard.press('Enter'); await pop.waitFor({ state: 'detached' });
check(await value('#persona-sel') === 'None', 'Home + Enter picks the first (None)');
await btn.focus(); await p.keyboard.press('Space'); await pop.waitFor();
await p.keyboard.press('End');
const last = (await p.locator('.sel-pop [role="option"]').last().innerText()).trim();
await p.keyboard.press('Enter'); await pop.waitFor({ state: 'detached' });
check(await value('#persona-sel') === last, 'End + Enter picks the last: ' + last);
await btn.focus(); await p.keyboard.press('ArrowDown'); await pop.waitFor();
await p.keyboard.type('con'); await p.keyboard.press('Enter'); await pop.waitFor({ state: 'detached' });
check(await value('#persona-sel') === 'Concise', 'type-ahead "con" + Enter picks Concise: ' + await value('#persona-sel'));
await btn.focus(); await p.keyboard.press('ArrowDown'); await pop.waitFor();
await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowUp'); await p.keyboard.press('ArrowUp');
const hiText = (await p.locator('.sel-pop [role="option"].hi').innerText()).trim();
const active = await p.locator('.sel-pop [role="listbox"]').getAttribute('aria-activedescendant');
check(!!active && (await p.locator(`#${active}`).innerText()).trim() === hiText, 'aria-activedescendant follows the highlight');
if (phone) { await p.locator('.sel-close').click(); await pop.waitFor({ state: 'detached' }); check(true, 'Close closes the sheet'); }
else { await p.keyboard.press('Escape'); await pop.waitFor({ state: 'detached' }); }
await pickOptionNone();
async function pickOptionNone() { await btn.click(); await p.locator('.sel-pop [role="option"]', { hasText: 'None' }).first().click(); await pop.waitFor({ state: 'detached' }); }

// compare-with list in the pill row (if a second model passed its check)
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
await p.locator('.wallet-toggle').click();
await p.locator('.sheet').waitFor();
const tabTx = p.getByRole('tab', { name: /transaction/i });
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
