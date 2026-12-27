// NIGHT-1af: on short phones the end of an intro step sat under the sticky button row with nothing saying there was
// more (iPhone SE, 375x667: step 3's 'Your IP address' / 'Who you are' lines, what the enclave cannot see). A 'More
// below' hint now shows while the end is hidden; a tap brings it into view and the hint goes; screens where the step fits never show it.
// Usage: node tests/browser/intromore.mjs <appUrl> [outDir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-intromore';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const open = async (width, height) => {
  const ctx = await b.newContext({ viewport: { width, height }, hasTouch: true, isMobile: browserName === 'chromium' });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000); p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url); await p.getByText('Skip intro').waitFor(); await p.evaluate(() => document.fonts.ready);
  return p;
};
const hidden = (p, text) => p.evaluate((text) => { const li = [...document.querySelectorAll('.sees li')].find((l) => l.textContent.includes(text));
  const nav = document.querySelector('.intro-nav').getBoundingClientRect(); return li.getBoundingClientRect().bottom > nav.top; }, text);
const lastHidden = (p) => p.evaluate(() => { const li = [...document.querySelectorAll('.sees li')].pop(); return li.getBoundingClientRect().bottom > document.querySelector('.intro-nav').getBoundingClientRect().top; });
const hint = (p) => p.locator('.intro-more');
const step3 = async (p) => { for (let n = 0; n < 2; n++) await p.getByRole('button', { name: 'Next', exact: true }).tap(); await p.getByText('Step 3 of 3').waitFor(); await p.waitForTimeout(400); };
const r = {};
try {
  // short phone: hidden lines -> hint; tap -> lines visible, hint gone
  const p = await open(375, 667); await step3(p);
  assert.ok(await hidden(p, 'Who you are'), 'test setup: the last line should start under the buttons at 375x667');
  await hint(p).waitFor({ state: 'visible' });
  const hb = await hint(p).boundingBox(), nb = await p.locator('.intro-nav').boundingBox();
  assert.ok(hb.y + hb.height <= nb.y, 'hint must sit above the button row'); assert.ok(hb.height >= 24, 'hint target too small');
  if (browserName === 'chromium') await p.screenshot({ path: `${out}/se-step3-hint.png`, caret: 'initial' });
  await hint(p).tap();
  await p.waitForFunction(() => !document.querySelector('.intro-more'), null, { timeout: 5000 });
  assert.ok(!(await hidden(p, 'Who you are')), 'after the tap the last line is still under the buttons');
  assert.ok(!(await hidden(p, 'Your IP address')), 'after the tap the IP line is still under the buttons');
  await p.getByRole('button', { name: 'Set up this device' }).waitFor({ state: 'visible' });
  // scrolling back up brings it back; going back a step re-measures
  await p.evaluate(() => scrollTo(0, 0)); await hint(p).waitFor({ state: 'visible' });
  r.short = 'hint, tap, gone, back on scroll up';
  // 390x844 (most phones): step 1 fits (no hint), step 2's Gateway card runs under the buttons (hint)
  const m = await open(390, 844); await m.waitForTimeout(400);
  assert.equal(await hint(m).count(), 0, 'hint on step 1 at 390x844');
  await m.getByRole('button', { name: 'Next', exact: true }).tap(); await m.getByText('Step 2 of 3').waitFor();
  assert.ok(await lastHidden(m), 'test setup: step 2 should be cut at 390x844');
  await hint(m).waitFor({ state: 'visible' });
  r.phone = 'step 1 none, step 2 hint';
  // tall screen: nothing hidden, no hint on any step
  const t = await open(1280, 1000);
  for (let n = 1; n <= 3; n++) { await t.waitForTimeout(400); assert.equal(await hint(t).count(), 0, `hint on step ${n} at 1280x1000`); if (n < 3) await t.getByRole('button', { name: 'Next', exact: true }).click(); }
  r.tall = 'no hint';
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, browser: browserName, ...r }));
} finally { await b.close(); }
