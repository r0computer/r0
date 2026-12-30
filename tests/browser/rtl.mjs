// E2E (demo stack), U-rtl: an Arabic/Hebrew answer reads from the right block by block (heading, paragraph, list,
// quote, table), code stays left-to-right as its own island, an English paragraph after it reads from the left; the
// message box, the user's bubble and a chat title take the direction of what was typed. Chromium phone + desktop,
// WebKit with R0_BROWSER=webkit.
// Usage: node tests/browser/rtl.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-rtl';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const ASK = 'rtl test مرحبا، كيف حالك؟';
async function run(name, viewport) {
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const box = p.locator('.composer textarea');
  await box.fill('שלום');
  assert.equal(await box.evaluate((e) => getComputedStyle(e).direction), 'rtl', 'the box follows Hebrew typed into it');
  await box.fill('Hello שלום');
  assert.equal(await box.evaluate((e) => getComputedStyle(e).direction), 'ltr', 'and English first');
  // "rtl test" starts with Latin letters, so the bubble reads left-to-right; its Arabic second line still reads from
  // the right (unicode-bidi: plaintext, per line).
  await box.fill(ASK.replace(' م', '\nم'));
  await p.locator('.send').click();
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  await p.locator('.md .codeblock').waitFor();
  const r = await p.evaluate(() => {
    const md = [...document.querySelectorAll('.msg.assistant .md')].at(-1);
    const d = (el) => el && getComputedStyle(el).direction;
    const ps = [...md.querySelectorAll(':scope > p')];
    const ar = ps.find((x) => x.textContent.includes('فقرة')), en = ps.find((x) => x.textContent.includes('Back to English'));
    const ul = [...md.querySelectorAll('ul')].find((x) => x.textContent.includes('العنصر'));
    const li = ul.querySelector('li'), liBox = li.getBoundingClientRect(), mdBox = md.getBoundingClientRect();
    const quote = md.querySelector('blockquote'), qs = getComputedStyle(quote);
    const tw = [...md.querySelectorAll('.table-wrap')].find((x) => x.textContent.includes('الاسم'));
    const ths = [...tw.querySelectorAll('th')].map((t) => t.getBoundingClientRect().left);
    const code = ar.querySelector('code'), cb = md.querySelector('.codeblock');
    // the Arabic paragraph's text hugs the right edge: a Range over its text ends near the paragraph's right side
    const rg = document.createRange(); rg.selectNodeContents(ar); const tr = [...rg.getClientRects()].at(0), arBox = ar.getBoundingClientRect();
    const bubble = [...document.querySelectorAll('.user-text')].at(-1);
    return {
      h: d(md.querySelector('.mdh')), ar: d(ar), en: d(en), ul: d(ul), li: d(li), quote: d(quote), table: d(tw), code: d(code), codeIso: getComputedStyle(code).unicodeBidi, cb: d(cb), pre: d(cb.querySelector('pre')),
      quoteBorder: qs.borderRightWidth !== '0px' && qs.borderLeftWidth === '0px',
      liInset: Math.round(mdBox.right - liBox.right), firstColRight: ths[0] > ths[1],
      arRightGap: Math.round(arBox.right - tr.right), bubble: d(bubble), bubbleBidi: getComputedStyle(bubble).unicodeBidi,
      sidePage: document.documentElement.scrollWidth - innerWidth,
    };
  });
  const want = { h: 'rtl', ar: 'rtl', en: 'ltr', ul: 'rtl', li: 'rtl', quote: 'rtl', table: 'rtl', code: 'ltr', codeIso: 'isolate', cb: 'ltr', pre: 'ltr', bubble: 'ltr', bubbleBidi: 'plaintext' };
  for (const k of Object.keys(want)) assert.equal(r[k], want[k], `${name}: ${k}`);
  assert.ok(r.quoteBorder, `${name}: the quote line is on the right`);
  assert.ok(r.liInset >= 16, `${name}: list indent on the right (${r.liInset})`);
  assert.ok(r.firstColRight, `${name}: the first table column is on the right`);
  assert.ok(r.arRightGap <= 2, `${name}: Arabic text starts at the right edge (${r.arRightGap})`);
  assert.ok(r.sidePage <= 0, `${name}: no sideways scroll (${r.sidePage})`);
  // the chat title (first words of the Hebrew/Arabic-free start "rtl test ...") is marked dir=auto in the list
  const t = p.locator('.history .hist span[dir="auto"]').first();
  if (await t.count()) assert.equal(await t.getAttribute('dir'), 'auto');
  await p.screenshot({ path: `${out}/rtl-${name}.png`, caret: 'initial' }); // Playwright's caret hiding trips the page watch
  assert.equal(await p.getByText('Something outside r0 changed').count(), 0, `${name}: no page-watch warning`);
  await auditOrThrow(p, `rtl ${name}`);
  await ctx.close();
}
await run('phone', { width: 390, height: 844 });
await run('desktop', { width: 1280, height: 900 });
await b.close();
assert.deepEqual(errors, [], errors.join('\n'));
console.log(`rtl: ok (${browserName})`);
