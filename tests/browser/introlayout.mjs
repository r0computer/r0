// E2E (demo stack): the intro's buttons. On phones "Next" stays in the same place on every step, at the bottom of the
// screen; it ends flush with the text at every width; the step marks are visible and nothing runs off the side.
// Usage: node tests/browser/introlayout.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-introlayout';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const r = {};
// the last case: Settings > Text size 'Larger' on the narrowest phone (before the fix the last button ('Start', once 'Set up this device') ran 20 px past
// the text into the screen edge)
await Promise.all([[320, 640], [390, 844], [844, 390], [1280, 820], [320, 640, '130']].map(async ([width, height, text]) => {
  const ctx = await b.newContext({ viewport: { width, height } });
  if (text) await ctx.addInitScript((v) => localStorage.setItem('r0-textsize', v), text);
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  await p.goto(url); await p.getByText('Skip intro').waitFor(); await p.evaluate(() => document.fonts.ready);
  const seen = [];
  for (const n of [1, 2, 3]) {
    await p.getByText(`Step ${n} of 3`).waitFor();
    const main = p.locator('.intro-nav .btn').last();
    seen.push(await p.evaluate(() => {
      const box = (s) => document.querySelector(s)?.getBoundingClientRect(), nav = box('.intro-nav');
      const btn = [...document.querySelectorAll('.intro-nav .btn')].at(-1).getBoundingClientRect(), dots = box('.intro .dots');
      return { right: Math.round(btn.right - box('.intro .i2-sentence').right), top: Math.round(btn.top), end: Math.round(innerHeight - nav.bottom), dots: !!dots?.width && dots.bottom <= innerHeight, wide: document.documentElement.scrollWidth - innerWidth };
    }));
    await p.screenshot({ path: `${out}/${width}${text ? `-text${text}` : ''}-${n}.png`, caret: 'initial' });
    if (n < 3) await main.click();
  }
  r[`${width}x${height}${text ? ` text ${text}%` : ''}`] = seen;
  for (const s of seen) { assert.equal(s.right, 0, 'flush right'); assert.ok(s.wide <= 0, 'no sideways scroll'); if (width >= 380 && height > 500) assert.ok(s.dots, 'step marks visible'); }
  // at Larger text the last button wraps to two lines, so only Next keeps one place
  if (width < 760) for (const s of text ? seen.slice(0, 2) : seen) { assert.equal(s.top, seen[0].top, 'the button stays in its place'); assert.ok(Math.abs(s.end) <= 1, 'at the bottom of the screen'); }
  // Back is on the left and works
  await p.getByRole('button', { name: 'Back' }).click(); await p.getByText('Step 2 of 3').waitFor();
}));
console.log(JSON.stringify(r)); await b.close();
