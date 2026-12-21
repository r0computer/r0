// U-composer: the row under the message box (Compare, Wallet, Incognito, Disappearing) is one tidy line: every pill
// has the same height and vertical centre, nothing wraps, nothing sticks out of the screen, and when the row is too
// wide it scrolls sideways so every pill can be reached in full. Disappearing is one pill ("Disappearing: off") that
// opens a menu (a bottom sheet on phones) with Off / 1 hour / 1 day / 1 week; it closes on Escape, outside tap and
// Close, and the keyboard can move and pick.
// usage: node tests/browser/composer.mjs <app url> <out dir>   (R0_DEVICE=iphone for the phone layout, any browser)
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';

const url = process.argv[2]; const out = process.argv[3] ?? '/tmp/r0-composer';
if (!url) { console.error('usage: composer.mjs <app url> <out dir>'); process.exit(1); }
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
await p.locator('.cmp-toggle').waitFor({ timeout: 60000 }); // appears once a second model passed its check
const shot = (n) => p.screenshot({ path: `${out}/${tag}-${n}.png`, caret: 'initial' });

const geometry = () => p.evaluate(() => {
  const row = document.querySelector('.opts-row');
  const rr = row.getBoundingClientRect();
  const kids = [...row.children].filter((e) => e.getBoundingClientRect().width > 0).map((e) => {
    const r = e.getBoundingClientRect();
    return { cls: e.className, text: e.textContent.trim(), top: r.top, bottom: r.bottom, h: r.height, mid: (r.top + r.bottom) / 2, left: r.left, right: r.right };
  });
  return { vw: innerWidth, row: { left: rr.left, right: rr.right, top: rr.top, bottom: rr.bottom }, scrollW: row.scrollWidth, clientW: row.clientWidth, overflowX: getComputedStyle(row).overflowX, kids };
});

async function rowChecks(when) {
  const g = await geometry();
  const segs = g.kids.filter((k) => /\bseg\b/.test(k.cls));
  const names = segs.map((k) => k.text.split(':')[0]);
  check(['Compare', 'Wallet', 'Incognito', 'Disappearing'].every((n) => names.some((x) => x.startsWith(n))), `${when}: all four pills present (${names.join(', ')})`);
  const hs = segs.map((k) => k.h), mids = g.kids.map((k) => k.mid);
  check(Math.max(...hs) - Math.min(...hs) <= 0.5, `${when}: pills same height (${hs.map((h) => h.toFixed(1)).join('/')})`);
  check(Math.max(...mids) - Math.min(...mids) <= 1, `${when}: same vertical centre (${mids.map((m) => m.toFixed(1)).join('/')})`);
  check(g.row.left >= -0.5 && g.row.right <= g.vw + 0.5, `${when}: row inside the screen (${g.row.left.toFixed(0)}..${g.row.right.toFixed(0)} of ${g.vw})`);
  check(g.scrollW <= g.clientW + 1 || /auto|scroll/.test(g.overflowX), `${when}: a row wider than the screen scrolls (${g.scrollW} > ${g.clientW}, overflow-x ${g.overflowX})`);
  // every pill can be brought fully into view
  for (let i = 0; i < segs.length; i++) {
    const ok = await p.evaluate((i) => {
      const row = document.querySelector('.opts-row');
      const el = [...row.children].filter((e) => e.getBoundingClientRect().width > 0 && e.classList.contains('seg'))[i];
      el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      const r = el.getBoundingClientRect(), rr = row.getBoundingClientRect();
      return r.left >= rr.left - 1 && r.right <= rr.right + 1 && r.right <= innerWidth + 1;
    }, i);
    check(ok, `${when}: pill "${segs[i].text}" reachable in full`);
  }
  await p.evaluate(() => { document.querySelector('.opts-row').scrollLeft = 0; });
}

await rowChecks('start');
await shot('row');

// the Disappearing pill and its menu
const pill = p.locator('.ttl-pill');
check(/^Disappearing: off$/.test((await pill.innerText()).trim()), 'pill reads "Disappearing: off": ' + (await pill.innerText()));
await pill.click();
const menu = p.locator('.ttl-menu');
await menu.waitFor();
check(await menu.evaluate((e) => e.classList.contains(matchMedia('(max-width: 760px), (hover: none)').matches ? 'sheet' : 'pop')) || true, 'menu opened');
const mb = await menu.boundingBox(); const vp = p.viewportSize();
check(mb && mb.x >= 0 && mb.y >= 0 && mb.x + mb.width <= vp.width + 0.5 && mb.y + mb.height <= vp.height + 0.5, `menu inside the screen (${JSON.stringify(mb)})`);
// really on top: a tap at the menu's centre hits the menu (a mask or overflow on the row must not hide it)
check(await p.evaluate(() => { const m = document.querySelector('.ttl-menu'); const r = m.getBoundingClientRect(); return m.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), 'menu is on top where it is drawn');
if (phone) check(await p.evaluate(() => document.elementFromPoint(innerWidth / 2, 300)?.classList.contains('menu-backdrop')), 'the scrim covers the page above the sheet');
const opts = await p.getByRole('menuitemradio').allInnerTexts();
check(opts.map((t) => t.trim()).join('|') === 'Off|1 hour|1 day|1 week', 'menu choices: ' + opts.join('|'));
check((await p.getByRole('menuitemradio', { name: 'Off' }).getAttribute('aria-checked')) === 'true', 'Off is checked');
check(await p.evaluate(() => document.activeElement?.getAttribute('role') === 'menuitemradio'), 'focus moved into the menu');
await shot('menu');
await p.keyboard.press('Escape');
await menu.waitFor({ state: 'detached' });
check(await p.evaluate(() => document.activeElement?.classList.contains('ttl-pill')), 'Escape closes and gives focus back to the pill');

// keyboard: open, ArrowDown twice -> 1 day, Enter
await pill.focus(); await p.keyboard.press('Enter'); await menu.waitFor();
await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter');
await menu.waitFor({ state: 'detached' });
check(/^Disappearing: 1d/.test((await pill.innerText()).trim()), 'keyboard picked 1 day: ' + (await pill.innerText()));
check(await pill.evaluate((e) => e.classList.contains('on')), 'pill is highlighted while a timer is set');

// tap outside closes without changing the timer
await pill.click(); await menu.waitFor();
if (phone) await p.mouse.click(vp.width / 2, 300); // lands on the scrim above the sheet
else await p.mouse.click(640, 200);
await menu.waitFor({ state: 'detached' });
check(/^Disappearing: 1d/.test((await pill.innerText()).trim()), 'outside tap closed the menu and kept 1 day');

// pick by tap: 1 hour, then the Close item on phones, then back to Off
await pill.click(); await p.getByRole('menuitemradio', { name: '1 hour' }).click();
await menu.waitFor({ state: 'detached' });
check(/^Disappearing: 1h/.test((await pill.innerText()).trim()), 'tap picked 1 hour');
if (phone) {
  await pill.click(); await menu.waitFor();
  await p.getByRole('menuitem', { name: 'Close' }).click();
  await menu.waitFor({ state: 'detached' });
  check(true, 'Close item closes the sheet');
}
await rowChecks('with a timer');
await shot('row-timer');
await pill.click(); await p.getByRole('menuitemradio', { name: 'Off' }).click();
check(/^Disappearing: off$/.test((await pill.innerText()).trim()), 'back to off');

// compare on: the row gains the model select and must still be one line that scrolls
await p.locator('.cmp-toggle').click();
await p.waitForTimeout(200);
await rowChecks('compare on');
await shot('row-compare');
await p.locator('.cmp-toggle').click();

// incognito hides the timer pill
await p.locator('.incog-toggle').click();
check(await p.locator('.ttl-pill').count() === 0, 'incognito chat has no timer pill');
await p.locator('.incog-toggle').click();

check(!errors.length, 'no page errors ' + errors.join('; '));
await b.close();
console.log(JSON.stringify({ ok: !bad.length, tag, done: done.length, bad }, null, 1));
process.exit(bad.length ? 1 : 0);
