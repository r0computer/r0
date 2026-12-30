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
// the demo stack's warning box under step 3 is not in the live app; on a tall screen (a 760 px column since the owner's
// note of 30 December) only the step itself must fit without scrolling
const scrollsLive = (p) => p.evaluate(() => { const s = document.querySelector('.i2-scroll'), c = document.querySelector('.i2-text .callout');
  const demo = c && /demo mode/.test(c.textContent) ? c.getBoundingClientRect().height + parseFloat(getComputedStyle(c).marginTop) : 0;
  return s.scrollHeight - demo > s.clientHeight + 1; });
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
  for (let n = 1; n <= 3; n++) { await t.getByText(`Step ${n} of 3`).waitFor(); assert.equal(await scrollsLive(t), false, `step ${n} scrolls at 1280x1000`); if (n < 3) await t.getByRole('button', { name: 'Next', exact: true }).click(); }
  r.tall = 'fits';
  // Owner, 30 December, the intro on a computer: (1) "More about this step" and "Other ways" on the setup page are the
  // 480 px card in the middle with round corners on all sides (it was a strip over the whole width); on a phone both stay
  // the sheet from below. (2) On a window taller than 800 px the intro and the setup column are at most 760 px and in the
  // middle (they were as tall as the window, the button far under the text).
  const card = (p) => p.getByRole('dialog').evaluate((d) => {
    const r = d.getBoundingClientRect(), cs = getComputedStyle(d);
    return { w: Math.round(r.width), left: Math.round(r.left), right: Math.round(innerWidth - r.right), top: Math.round(r.top), bottom: Math.round(innerHeight - r.bottom),
      corners: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(parseFloat) };
  });
  const column = (p, sel) => p.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { h: Math.round(r.height), top: Math.round(r.top), bottom: Math.round(innerHeight - r.bottom) }; }, sel);
  for (const [w, h] of [[1920, 1080], [2540, 1400], [1280, 1000], [1280, 720], [390, 844]]) {
    const p = await open(w, h); const tag = `${w}x${h}`, phone = w <= 760;
    const sizes = [];
    for (const [sel, more, name] of [['.onboard.intro2', 'More about this step', 'intro'], ['.onboard.setup2', 'Other ways', 'setup']]) {
      if (name === 'setup') { for (let n = 1; n < 3; n++) await p.getByRole('button', { name: 'Next', exact: true }).click(); await p.getByRole('button', { name: 'Start' }).click(); await p.getByText('Start without a lock').waitFor(); }
      const c = await column(p, sel);
      if (h > 800 && !phone) {
        assert.ok(c.h <= 760 && c.h >= 600, `${tag} ${name}: column ${c.h} px tall`);
        assert.ok(Math.abs(c.top - c.bottom) <= 2, `${tag} ${name}: column not in the middle (${c.top} above, ${c.bottom} under)`);
      } else assert.ok(Math.abs(c.h - h) <= 1 && c.top === 0, `${tag} ${name}: column ${c.h} px of ${h}, top ${c.top}`);
      await p.getByRole('button', { name: more }).click(); await p.getByRole('dialog').waitFor(); await p.waitForTimeout(350);
      const k = await card(p);
      if (phone) {
        assert.ok(k.w === w && k.bottom <= 1 && k.corners[2] === 0 && k.corners[3] === 0 && k.corners[0] > 0, `${tag} ${name}: not the sheet from below ${JSON.stringify(k)}`);
      } else {
        assert.equal(k.w, 480, `${tag} ${name}: ${k.w} px wide`);
        assert.ok(Math.abs(k.left - k.right) <= 2 && Math.abs(k.top - k.bottom) <= 2, `${tag} ${name}: not in the middle ${JSON.stringify(k)}`);
        assert.ok(k.corners.every((x) => x >= 12), `${tag} ${name}: corners ${k.corners}`);
      }
      if (browserName === 'chromium' && (w === 1920 || w === 390)) await p.screenshot({ path: `${out}/desk-${tag}-${name}-more.png`, caret: 'initial' });
      await p.keyboard.press('Escape'); await p.getByRole('dialog').waitFor({ state: 'detached' });
      sizes.push(`${name} ${c.h}${phone ? '' : `/${k.w}`}`);
    }
    r[`desk ${tag}`] = sizes.join(', ');
    await p.context().close();
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, browser: browserName, ...r }));
} finally { await b.close(); }
