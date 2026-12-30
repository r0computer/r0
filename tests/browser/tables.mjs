// E2E (demo stack): U-tablewords. A table with more columns than the screen has room for scrolls inside its box: no
// word is cut in the middle, a hash and a web address still break, the page itself does not scroll sideways. Two
// compared answers stand below each other on narrow windows and get more room than one answer on wide ones.
// Usage: node tests/browser/tables.mjs <appUrl> <outDir>
import { tool } from './_look.mjs';
// APP-look: Compare is behind the plus (Tools > Compare models, a sub page): the first model offered turns it on, and the
// box then shows a "Compare: <model>" chip
async function compareOn(p) {
  await tool(p, 'Compare models');
  await p.locator('.tools [role=menuitemradio]').filter({ hasNotText: /^Off/ }).first().click();
  const t = p.locator('.tools'); for (let i = 0; i < 3 && (await t.count()); i++) { await t.locator('button').first().focus().catch(() => {}); await p.keyboard.press('Escape'); await p.waitForTimeout(100); }
  await p.locator('.tool-chip').filter({ hasText: /^Compare/ }).waitFor();
}
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-tables';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch(), r = {};
await Promise.all([[390, 844], [820, 1180], [1700, 1000]].map(async ([width, height]) => {
  const p = await (await b.newContext({ viewport: { width, height }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } })).newPage(); p.setDefaultTimeout(15000);
  await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo/ }).waitFor({ timeout: 30000 });
  const box = p.locator('.composer textarea'), look = () => p.evaluate(() => {
    const lines = (n) => { const g = document.createRange(); g.selectNodeContents(n); return new Set([...g.getClientRects()].map((x) => Math.round(x.top))).size; };
    const cells = [...document.querySelectorAll('.md th, .md td')];
    return { cut: cells.filter((c) => /^\w+$/.test(c.textContent) && c.textContent.length < 20 && lines(c) > 1).map((c) => c.textContent),
      long: [...document.querySelectorAll('.md td .long')].map((e) => [lines(e) > 1, Math.round(e.getBoundingClientRect().width)]),
      wide: document.documentElement.scrollWidth - innerWidth, boxed: [...document.querySelectorAll('.table-wrap')].every((w) => w.getBoundingClientRect().right <= document.querySelector('.msgs').getBoundingClientRect().right) };
  });
  const check = (s) => { assert.deepEqual(s.cut, [], 'words cut in the middle'); assert.ok(s.long.length >= 2 && s.long.every(([, w]) => w >= 120 && w < 420), JSON.stringify(s.long)); assert.ok(s.wide <= 0 && s.boxed, 'stays in its box'); };
  await box.fill('table test'); await box.press('Enter');
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  r[width] = await look(); await p.screenshot({ path: `${out}/table-${width}.png`, caret: 'initial' }); check(r[width]);
  await compareOn(p);
  await box.fill('table test'); await box.press('Enter');
  await p.locator('.cmp-col.alt .answer-row').waitFor({ timeout: 40000 }); // APP-look: the answer's row await p.locator('.send:not(.stop)').waitFor({ timeout: 40000 });
  const c = await p.locator('.cmp-col').evaluateAll((els) => els.map((e) => { const x = e.getBoundingClientRect(); return { left: Math.round(x.left), width: Math.round(x.width) }; }));
  r[`${width} compare`] = c; await p.screenshot({ path: `${out}/compare-${width}.png`, caret: 'initial' }); check(await look());
  if (width < 960) assert.equal(c[0].left, c[1].left, 'below each other'); else { assert.ok(c[0].left < c[1].left && c[0].width > 500, 'side by side, with room'); }
}));
console.log(JSON.stringify(r)); await b.close();
