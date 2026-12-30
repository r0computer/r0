// E2E (demo stack), U-math: formulas in an answer become native MathML inside r0's own renders (no page watch warning),
// prices stay text, an unreadable formula shows its source, and nothing makes the page scroll sideways on a phone.
// Usage: node tests/browser/math.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-math';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
async function run(name, viewport) {
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  const loaded = []; p.on('request', (r) => { if (/temml/i.test(r.url())) loaded.push(r.url()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  assert.equal(loaded.length, 0, 'the formula code is not loaded before an answer needs it');
  await p.locator('.composer textarea').fill('math test');
  await p.locator('.send').click();
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  await p.locator('.math-block math').nth(3).waitFor();
  assert.ok(loaded.length > 0);
  const r = await p.evaluate(() => {
    const md = document.querySelector('.msg.assistant .md');
    const ns = [...md.querySelectorAll('math, math *')].every((e) => e.namespaceURI === 'http://www.w3.org/1998/Math/MathML');
    const frac = md.querySelector('.math-block mfrac').getBoundingClientRect(), line = parseFloat(getComputedStyle(md).fontSize);
    return { blocks: md.querySelectorAll('.math-block math').length, inline: md.querySelectorAll('.math-inline math').length, ns, tall: frac.height / line,
      src: [...md.querySelectorAll('.math-src')].map((e) => e.textContent), li: [...md.querySelectorAll('li')].at(-1).textContent,
      page: document.documentElement.scrollWidth - innerWidth, msgs: document.querySelector('.msgs').scrollWidth - document.querySelector('.msgs').clientWidth,
      wide: [...md.querySelectorAll('.math-block')].some((e) => e.scrollWidth > e.clientWidth + 1) };
  });
  assert.equal(r.blocks, 4); assert.equal(r.inline, 3); assert.ok(r.ns, 'MathML namespace');
  assert.ok(r.tall > 1.6, `a fraction is stacked (${r.tall})`);
  assert.deepEqual(r.src, ['$\\notacommand{x}$']);
  assert.match(r.li, /It costs \$5 to \$10, or \$20\/month\./);
  assert.ok(r.page <= 0 && r.msgs <= 0, JSON.stringify(r));
  if (viewport.width < 500) assert.ok(r.wide, 'the long formula scrolls in its own box');
  assert.equal(await p.locator('.page-watch').count(), 0, 'no page watch warning');
  await p.evaluate(() => document.querySelector('.msgs').scrollTo(0, 260));
  await p.screenshot({ path: `${out}/math-${name}.png`, caret: 'initial' });
  // formulas added by something else than r0 are still reported
  await p.evaluate(() => document.querySelector('.md').append(document.createElementNS('http://www.w3.org/1998/Math/MathML', 'math')));
  await p.locator('.page-watch').waitFor();
  await ctx.close();
  return r;
}
const res = await Promise.all([run('desktop', { width: 1100, height: 900 }), run('phone', { width: 390, height: 780 })]);
console.log(JSON.stringify({ ok: true, browser: browserName, res, errors }));
await b.close();
if (errors.length) process.exit(1);
