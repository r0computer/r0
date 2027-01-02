// U-dismiss: every sheet, popover and picker closes on a tap/click outside, Escape, its visible close button and (on
// phones) a swipe down; the side menu swipes left. Closing never changes the chosen model, and a tap on a scrim never
// falls through to the button under it.
// usage: node tests/browser/dismiss.mjs <app url> <out dir>   (R0_DEVICE=iphone for the phone layout, any browser)
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';

const url = process.argv[2]; const out = process.argv[3] ?? '/tmp/r0-dismiss';
if (!url) { console.error('usage: dismiss.mjs <app url> <out dir>'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
const phone = process.env.R0_DEVICE === 'iphone';
const tag = `${browserName}-${phone ? 'phone' : 'desktop'}`;
const bad = [], done = [];
const b = await chromium.launch();
const p = await b.newPage(phone ? {} : { viewport: { width: 1280, height: 800 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('textarea').waitFor({ timeout: 30000 });
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });

const pickerOpen = () => p.locator('.picker-pop').count().then((n) => n > 0);
const chosen = () => p.locator('.model-btn .model-name').innerText();
const state = async () => ({ model: await chosen(), msgs: await p.locator('.msg').count(), text: await p.locator('textarea').inputValue(), sheets: await p.locator('.sheet-bg, .row-menu, .picker-pop').count() });
/** a touch drag made of real TouchEvents (Playwright has no swipe) */
const swipe = (sel, dx, dy) => p.evaluate(async ([sel, dx, dy]) => {
  const el = document.querySelector(sel); const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + 12;
  // Real TouchEvents where the browser can build them (Chromium); else (Playwright WebKit on Linux has no Touch
  // constructor) plain events of the same type that carry the same touches, which reach the same listeners.
  let real = true;
  try { new Touch({ identifier: 1, target: el, clientX: x, clientY: y }); } catch { real = false; }
  const fire = (type, X, Y) => {
    if (real) {
      const t = new Touch({ identifier: 1, target: el, clientX: X, clientY: Y });
      el.dispatchEvent(new TouchEvent(type, { touches: type === 'touchend' ? [] : [t], changedTouches: [t], bubbles: true, cancelable: true }));
    } else {
      const e = new Event(type, { bubbles: true, cancelable: true }); const t = { identifier: 1, target: el, clientX: X, clientY: Y };
      Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [t] }); Object.defineProperty(e, 'changedTouches', { value: [t] });
      el.dispatchEvent(e);
    }
  };
  fire('touchstart', x, y);
  for (let i = 1; i <= 8; i++) { fire('touchmove', x + dx * i / 8, y + dy * i / 8); await new Promise((res) => setTimeout(res, 16)); }
  fire('touchend', x + dx, y + dy);
  return 'ok';
}, [sel, dx, dy]).then((r) => { if (r !== 'ok') { skipped.add('synthetic touch events (' + r + ')'); return false; } return true; });
const skipped = new Set();
/** swipe and expect closed; where the browser cannot make touch events, note it and close with Escape instead */
async function swipeOr(what, sel, dx, dy, isOpen, before) {
  if (await swipe(sel, dx, dy)) return expectClosed(what, isOpen, before);
  await p.keyboard.press('Escape'); await settle();
}
const tapAt = async (x, y) => { if (phone) await p.touchscreen.tap(x, y); else await p.mouse.click(x, y); };
const settle = () => p.waitForTimeout(350);
async function expectClosed(what, isOpen, before) {
  await settle();
  if (await isOpen()) { bad.push(`${what}: still open`); return; }
  const now = await state();
  if (now.model !== before.model) bad.push(`${what}: model changed (${before.model} -> ${now.model})`);
  if (now.msgs !== before.msgs || now.text !== before.text) bad.push(`${what}: the tap reached something under it (messages ${before.msgs}->${now.msgs}, box "${now.text.slice(0, 30)}")`);
  done.push(what);
}

// --- model picker -------------------------------------------------------------------------------------------------
const openPicker = async () => { await p.locator('.model-btn').click(); await p.locator('.picker-pop').waitFor(); await settle(); };
let s0 = await state();
await openPicker(); await p.keyboard.press('Escape'); await expectClosed('picker: Escape', pickerOpen, s0);
await openPicker(); await p.getByRole('button', { name: 'Close model list' }).click(); await expectClosed('picker: close button', pickerOpen, s0);
// tap outside: right over a starter prompt button, which must not fire
await openPicker();
const starter = p.locator('.starters button, button.starter').first();
let target;
if (await starter.count()) { const r = await starter.boundingBox(); if (r) target = { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }
if (phone) {
  // on phones the list is a bottom sheet over a scrim: tap the scrim above the sheet
  const top = (await p.locator('.picker-pop').boundingBox()).y;
  if (!target || target.y >= top - 4) target = { x: 195, y: Math.max(20, top / 2) };
  if (!(await p.locator('.picker-scrim').count())) bad.push('picker: no scrim on phone');
} else if (!target) { const r = await p.locator('.picker-pop').boundingBox(); target = { x: r.x + r.width / 2, y: Math.min(r.y + r.height + 60, 780) }; } // below the list (APP-look: the list is taller; 900,400 fell inside it)
await tapAt(target.x, target.y); await expectClosed('picker: tap outside', pickerOpen, s0);
if (phone) {
  // a long list leaves only the header strip free: a tap there, right over the model button, must close and not reopen
  const mb = await p.locator('.model-btn').boundingBox();
  await openPicker();
  if ((await p.locator('.picker-pop').boundingBox()).y > mb.y + mb.height) { await tapAt(mb.x + mb.width / 2, mb.y + mb.height / 2); await expectClosed('picker: tap on the scrim over the model button', pickerOpen, s0); } else await p.keyboard.press('Escape');
}
if (phone) { await openPicker(); await swipeOr('picker: swipe down', '.picker-pop .picker-head', 0, 220, pickerOpen, s0); }
await p.screenshot({ path: `${out}/u-dismiss-${tag}.png`, caret: 'initial' }).catch(() => {});

// --- sheets (Settings, Account) -------------------------------------------------------------------------------------
const sheetOpen = () => p.locator('.sheet-bg').count().then((n) => n > 0);
const openSheet = async (label) => {
  await acctItem(p, label);
  await p.locator('.sheet').waitFor(); await settle();
};
for (const label of ['Settings', 'Account']) {
  s0 = await state();
  await openSheet(label); await p.keyboard.press('Escape'); await expectClosed(`${label}: Escape`, sheetOpen, s0);
  await openSheet(label); await p.locator('.sheet .sheet-head .x').click(); await expectClosed(`${label}: close button`, sheetOpen, s0);
  await openSheet(label);
  const box = await p.locator('.sheet').boundingBox();
  await tapAt(phone ? 195 : 30, phone ? Math.max(12, box.y / 2) : 30); await expectClosed(`${label}: tap outside`, sheetOpen, s0);
  if (phone) { await openSheet(label); await swipeOr(`${label}: swipe down`, '.sheet .sheet-head', 0, 240, sheetOpen, s0); }
}

// --- side menu (phones) ---------------------------------------------------------------------------------------------
if (phone) {
  const drawerOpen = () => p.locator('.drawer.open').count().then((n) => n > 0);
  s0 = await state();
  const openDrawer = async () => { await p.getByRole('button', { name: 'Menu', exact: true }).click(); await settle(); };
  await openDrawer(); await p.keyboard.press('Escape'); await expectClosed('side menu: Escape', drawerOpen, s0);
  await openDrawer(); await p.getByRole('button', { name: 'Close menu' }).click(); await expectClosed('side menu: close button', drawerOpen, s0);
  await openDrawer(); await tapAt(380, 400); await expectClosed('side menu: tap outside', drawerOpen, s0);
  await openDrawer(); await swipeOr('side menu: swipe left', '.drawer', -200, 0, drawerOpen, s0);
}

if (errors.length) bad.push(...errors.map((e) => 'page error: ' + e));
await b.close();
console.log(JSON.stringify({ ok: !bad.length, tag, checked: done.length, skipped: [...skipped], bad }, null, 1));
process.exit(bad.length ? 1 : 0);
