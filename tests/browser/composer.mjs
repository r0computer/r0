// U-composer: the row in the message box (plus, the tools that are on as chips, microphone, Send) is one tidy line:
// every control on the same vertical centre, nothing wraps, nothing sticks out of the screen, and when the chips are too
// wide they scroll sideways so every chip can be reached in full. Disappearing (APP-look: behind the plus, Tools >
// Disappearing, a sheet on phones, a panel on the desktop) offers Off / 1 hour / 1 day / 1 week; the panel closes on
// Escape, outside tap and Close, and the keyboard can move and pick. A timer that is on shows as a chip "Gone in ...".
// usage: node tests/browser/composer.mjs <app url> <out dir>   (R0_DEVICE=iphone for the phone layout, any browser)
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';
import { openTools, tool } from './_look.mjs';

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
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('textarea').waitFor({ timeout: 30000 });
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
const shot = (n) => p.screenshot({ path: `${out}/${tag}-${n}.png`, caret: 'initial' });


const geometry = () => p.evaluate(() => {
  const row = document.querySelector('.box-row'), chips = document.querySelector('.tool-chips');
  const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, mid: (r.top + r.bottom) / 2 }; };
  const kids = [...row.children].filter((e) => e.getBoundingClientRect().width > 0 && getComputedStyle(e).position !== 'absolute').map((e) => ({ cls: e.className, ...box(e) }));
  const segs = [...chips.children].map((e) => ({ text: e.innerText.trim(), ...box(e) }));
  return { vw: innerWidth, row: box(row), kids, segs, chipsBox: box(chips), scrollW: chips.scrollWidth, clientW: chips.clientWidth };
});
async function rowChecks(when, want = []) {
  const g = await geometry();
  const names = g.segs.map((x) => x.text);
  check(want.every((n) => names.some((x) => x.startsWith(n))), `${when}: chips present (${names.join(', ')}; want ${want.join(', ')})`);
  const mids = g.kids.map((k) => k.mid);
  check(Math.max(...mids) - Math.min(...mids) <= 1, `${when}: one line, same centre (${g.kids.map((k) => k.cls + ' ' + k.mid.toFixed(1)).join(' / ')})`);
  const cm = g.segs.map((x) => x.mid);
  check(!cm.length || Math.max(...cm) - Math.min(...cm) <= 0.5, `${when}: chips on one line`);
  check(g.row.left >= -0.5 && g.row.right <= g.vw + 0.5, `${when}: row inside the screen (${g.row.left.toFixed(0)}..${g.row.right.toFixed(0)} of ${g.vw})`);
  // every chip can be brought fully into view
  for (let i = 0; i < g.segs.length; i++) {
    const ok = await p.evaluate((i) => {
      const row = document.querySelector('.tool-chips'); const el = row.children[i];
      el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      const r = el.getBoundingClientRect(), rr = row.getBoundingClientRect();
      return r.left >= rr.left - 0.5 && r.right <= rr.right + 0.5 && r.left >= -0.5 && r.right <= innerWidth + 0.5;
    }, i);
    check(ok, `${when}: chip "${g.segs[i].text}" reachable in full`);
  }
  await p.evaluate(() => { document.querySelector('.tool-chips').scrollLeft = 0; });
}
const tools = p.locator('.tools');
const page = p.locator('.tools [role=menu][aria-label="Delete this chat after"]');
const chip = p.locator('.tool-chips .tool-chip').filter({ hasText: /^Gone in / });
const timer = async () => ((await chip.count()) ? (await chip.innerText()).trim() : 'off');
const openTimer = async () => { await tool(p, 'Disappearing'); await page.waitFor(); };

await rowChecks('start');
await shot('row');

// Disappearing behind the plus
check(await timer() === 'off', 'no timer chip at the start');
check(/Off$/.test((await tools.count() ? '' : (await openTools(p), '')) + (await p.locator('.tools-row').filter({ hasText: /^Disappearing/ }).innerText()).replace(/\s+/g, ' ').trim()), 'Tools row reads "Disappearing Off": ' + await p.locator('.tools-row').filter({ hasText: /^Disappearing/ }).innerText());
await openTimer();
const mb = await tools.boundingBox(); const vp = p.viewportSize();
check(mb && mb.x >= 0 && mb.y >= 0 && mb.x + mb.width <= vp.width + 0.5 && mb.y + mb.height <= vp.height + 0.5, `panel inside the screen (${JSON.stringify(mb)})`);
// really on top: a tap at the panel's centre hits the panel
check(await p.evaluate(() => { const m = document.querySelector('.tools'); const r = m.getBoundingClientRect(); return m.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), 'panel is on top where it is drawn');
if (phone) check(await p.evaluate(() => document.elementFromPoint(innerWidth / 2, 120)?.classList.contains('menu-backdrop')), 'the scrim covers the page above the sheet');
const opts = await page.getByRole('menuitemradio').allInnerTexts();
check(opts.map((t) => t.trim()).join('|') === 'Off|1 hour|1 day|1 week', 'choices: ' + opts.join('|'));
check((await page.getByRole('menuitemradio', { name: 'Off' }).getAttribute('aria-checked')) === 'true', 'Off is checked');
check(await p.evaluate(() => !!document.activeElement?.closest('.tools')), 'focus moved into the panel');
await shot('menu');
// Escape: first back to the tools, then the panel closes and focus is back on the plus
await p.keyboard.press('Escape'); if (await tools.count()) await p.keyboard.press('Escape');
await tools.waitFor({ state: 'detached' });
check(await p.evaluate(() => document.activeElement?.classList.contains('plus')), 'Escape closes and gives focus back to the plus');

// keyboard: open, move to 1 day, Enter
await p.locator('.plus').focus(); await p.keyboard.press('Enter'); await tools.waitFor();
await p.locator('.tools-row').filter({ hasText: /^Disappearing/ }).focus(); await p.keyboard.press('Enter'); await page.waitFor();
await page.getByRole('menuitemradio', { name: 'Off' }).focus();
await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown');
check(await p.evaluate(() => document.activeElement?.textContent?.trim() === '1 day'), 'ArrowDown moves through the choices: ' + await p.evaluate(() => document.activeElement?.textContent?.trim()));
await p.keyboard.press('Enter');
if (await tools.count()) { await p.keyboard.press('Escape'); await tools.waitFor({ state: 'detached' }); }
check(/^Gone in 1 day/.test(await timer()), 'keyboard picked 1 day: ' + await timer());

// tap outside closes without changing the timer
await openTimer();
if (phone) await p.mouse.click(vp.width / 2, 120); // lands on the scrim above the sheet
else await p.mouse.click(640, 200);
await tools.waitFor({ state: 'detached' });
check(/^Gone in 1 day/.test(await timer()), 'outside tap closed the panel and kept 1 day');

// pick by tap: 1 hour, then the Close button on phones, then back to Off
await openTimer(); await page.getByRole('menuitemradio', { name: '1 hour' }).click();
if (await tools.count()) { await p.keyboard.press('Escape'); await tools.waitFor({ state: 'detached' }); }
check(/^Gone in 1 hour/.test(await timer()), 'tap picked 1 hour: ' + await timer());
if (phone) {
  await openTools(p);
  await tools.getByRole('button', { name: 'Close', exact: true }).click();
  await tools.waitFor({ state: 'detached' });
  check(true, 'Close closes the sheet');
}
await rowChecks('with a timer', ['Gone in']);
await shot('row-timer');
await p.getByRole('button', { name: 'Turn off the timer' }).click();
check(await timer() === 'off', 'back to off (the chip\'s cross)');

// compare on: the row gains a chip and must still be one line that scrolls
await tool(p, 'Compare models');
await p.locator('.tools [role=menuitemradio]').nth(1).click();
if (await tools.count()) { await p.keyboard.press('Escape'); await tools.waitFor({ state: 'detached' }); }
await openTimer(); await page.getByRole('menuitemradio', { name: '1 week' }).click();
if (await tools.count()) { await p.keyboard.press('Escape'); await tools.waitFor({ state: 'detached' }); }
await rowChecks('compare and timer on', ['Compare', 'Gone in']);
await shot('row-compare');
await p.getByRole('button', { name: 'Turn off Compare' }).click();
await p.getByRole('button', { name: 'Turn off the timer' }).click();

// incognito: no timer (the Disappearing row says why, no chip)
await openTools(p); await p.locator('.tools [role=switch]').filter({ hasText: /^Incognito/ }).click();
await tools.waitFor({ state: 'detached' }); // a switch of chat closes the panel
await openTools(p);
const dis = p.locator('.tools-row').filter({ hasText: /^Disappearing/ });
check(await dis.isDisabled() && /never saved/.test(await dis.innerText()), 'incognito chat offers no timer: ' + (await dis.innerText()).replace(/\s+/g, ' '));
check(await chip.count() === 0, 'incognito chat has no timer chip');
await p.locator('.tools [role=switch]').filter({ hasText: /^Incognito/ }).click(); // the panel is still open; a switch of chat closes it
await tools.waitFor({ state: 'detached' });

check(!errors.length, 'no page errors ' + errors.join('; '));
await b.close();
console.log(JSON.stringify({ ok: !bad.length, tag, done: done.length, bad }, null, 1));
process.exit(bad.length ? 1 : 0);
