// NIGHT-1af, APP-look intro: on short phones nothing of a step may hide under the button row. The intro now keeps the
// button row at the bottom and scrolls only the part above it, so every line (the notes, the demo warning, "More about
// this step") can be reached on the smallest phone, and the longer words of each step stand in the "More about this
// step" sheet, whose end can be reached too. A tall screen needs no scrolling at all.
// Usage: node tests/browser/intromore.mjs <appUrl> [outDir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-intromore';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const open = async (width, height, text) => {
  const ctx = await b.newContext({ viewport: { width, height }, hasTouch: true, isMobile: browserName === 'chromium', reducedMotion: 'reduce' });
  if (text) await ctx.addInitScript((v) => localStorage.setItem('r0-textsize', v), text);
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url); await p.getByText('Skip intro').waitFor(); await p.evaluate(() => document.fonts.ready);
  return p;
};
/** Every line of the step, scrolled into view inside the intro, ends above the button row, and the row is on screen. */
const reachable = (p) => p.evaluate(async () => {
  const nav = document.querySelector('.intro-nav').getBoundingClientRect();
  const bad = [];
  if (nav.bottom > innerHeight + 1 || nav.top < 0) bad.push('button row off screen');
  for (const el of document.querySelectorAll('.i2-text h1, .i2-sentence, .i2-notes li, .i2-text .callout, .i2-more')) {
    el.scrollIntoView({ block: 'nearest' }); await new Promise((r) => requestAnimationFrame(r));
    const r = el.getBoundingClientRect(), n = document.querySelector('.intro-nav').getBoundingClientRect();
    if (r.bottom > n.top + 1 || r.top < 0) bad.push(el.textContent.slice(0, 40));
  }
  return bad;
});
const scrolls = (p) => p.evaluate(() => { const s = document.querySelector('.i2-scroll'); return s.scrollHeight > s.clientHeight + 1; });
const r = {};
try {
  for (const [w, h, text] of [[375, 667], [320, 568], [320, 640, '130'], [390, 844]]) {
    const p = await open(w, h, text); const seen = [];
    for (let n = 1; n <= 3; n++) {
      await p.getByText(`Step ${n} of 3`).waitFor();
      const bad = await reachable(p); assert.deepEqual(bad, [], `${w}x${h}${text ? ' text ' + text : ''} step ${n}: hidden under the buttons`);
      // the longer words of the step: the sheet opens, its last line can be reached, Escape closes it and the step stays
      await p.getByRole('button', { name: 'More about this step' }).click();
      const sheet = p.getByRole('dialog'); await sheet.waitFor();
      const end = await sheet.evaluate((d) => { const last = [...d.querySelectorAll('p, li')].pop(); last.scrollIntoView({ block: 'nearest' }); const r = last.getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.top >= 0; });
      assert.ok(end, `step ${n}: the end of "More about this step" cannot be reached`);
      if (browserName === 'chromium' && w === 375) await p.screenshot({ path: `${out}/se-step${n}-more.png`, caret: 'initial' });
      await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
      if (!(await p.locator('.i2-scroll').count())) throw new Error(`${w}x${h} step ${n}: the intro closed with the sheet`);
      seen.push(await scrolls(p) ? 'scrolls' : 'fits');
      if (n < 3) await p.getByRole('button', { name: 'Next', exact: true }).click();
    }
    await p.getByRole('button', { name: 'Start' }).waitFor({ state: 'visible' });
    r[`${w}x${h}${text ? ' text ' + text : ''}`] = seen.join(' ');
  }
  // tall screen: nothing to scroll on any step
  const t = await open(1280, 1000);
  for (let n = 1; n <= 3; n++) { await t.getByText(`Step ${n} of 3`).waitFor(); assert.equal(await scrolls(t), false, `step ${n} scrolls at 1280x1000`); if (n < 3) await t.getByRole('button', { name: 'Next', exact: true }).click(); }
  r.tall = 'fits';
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, browser: browserName, ...r }));
} finally { await b.close(); }
