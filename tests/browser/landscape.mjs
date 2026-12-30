// U-landscape (demo stack): a phone held sideways (844x390 and 667x375, touch). The chat keeps most of the height, every
// control stays 44 px, nothing scrolls sideways, the notch's side is kept free, sheets fit. Usage: landscape.mjs <url> [out]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [U = 'http://127.0.0.1:14173/', OUT = '/tmp/r0-land'] = process.argv.slice(2); fs.mkdirSync(OUT, { recursive: true });
const b = await chromium.launch(), out = {};
/** With notices above the message box (out of credits, an attached document) the box keeps its width and its row of tools stays one row under the text. */
async function notices(width, height) {
  const ctx = await b.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true }), p = await ctx.newPage();
  await p.route('**/api/credits/free*', (r) => r.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"no more today"}' }));
  await p.goto(U); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.chip.notice', { hasText: 'Get free or test credits' }).waitFor({ timeout: 30000 }); // a refused claim (429) shows the shared-address note since SA-sharedip
  await p.locator('#r0-file') /* APP-look: the composer's file input */.setInputFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }); await p.getByText('a.txt').first().waitFor();
  if (browserName === 'chromium') await p.screenshot({ path: `${OUT}/notices-${width}.png`, caret: 'initial' });
  // APP-look: the tools are one row inside the box (plus, chips, mic, Send) under the text; the notice sits above the box and the
  // attached document as a chip inside it, above the text
  const m = await p.evaluate(() => { const c = document.querySelector('.composer'), r = (s) => c.querySelector(s).getBoundingClientRect(), row = r('.box-row'), t = r('textarea');
    return { box: t.width / innerWidth, t: t.height, row: row.height, beside: row.top >= t.bottom - 1 && row.width >= t.width - 1, above: [...c.querySelectorAll('.notices > *, .box-chips > *')].filter((e) => e.getBoundingClientRect().height > 4).map((e) => [e.className, Math.round(e.getBoundingClientRect().width / innerWidth * 100), e.getBoundingClientRect().bottom <= t.top + 1]) }; });
  out['notices' + width] = m; assert.ok(m.box > 0.3 && m.row < 60 && m.beside, 'the message box is squeezed: ' + JSON.stringify(m));
  assert.ok(m.above.length >= 2 && m.above.every((x) => x[2]), 'notices sit above the box: ' + JSON.stringify(m)); await ctx.close();
}
async function run(width, height, min) {
  const ctx = await b.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.7.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(), errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  const shot = (n) => browserName === 'chromium' ? p.screenshot({ path: `${OUT}/${n}-${width}.png`, caret: 'initial' }) : undefined;
  await p.goto(U); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.getByText(/Demo mode: not private/).first().waitFor({ timeout: 30000 }); await shot('empty');
  const box = p.getByLabel('Message', { exact: true });
  await box.fill('hello'); await p.locator('.send').click();
  await p.getByRole('button', { name: 'Copy answer' }).first().waitFor({ timeout: 40000 }); await p.locator('.send:not(.stop)').waitFor(); await shot('answer');
  const m = await p.evaluate(() => {
    const h = (s) => Math.round(document.querySelector(s)?.getBoundingClientRect().height ?? 0), top = document.querySelector('.top').getBoundingClientRect(), c = document.querySelector('.composer').getBoundingClientRect();
    // tap areas may be larger than the drawn control: is the control still hit 20 px above and below its middle?
    const small = [...document.querySelectorAll('.top button, .composer > .row > .icon, .composer > .row > button')].filter((e) => e.offsetParent && !e.disabled).filter((e) => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [-20, 20].some((d) => !e.contains(document.elementFromPoint(x, y + d))); }).map((e) => e.getAttribute('aria-label') || e.textContent.trim().slice(0, 20));
    return { top: h('.top'), composer: h('.composer'), chat: Math.round(c.top - top.bottom), inner: innerHeight, wide: document.documentElement.scrollWidth - innerWidth, small, parts: [...document.querySelector('.composer').children].map((e) => e.className + ':' + Math.round(e.getBoundingClientRect().height)) };
  });
  out[width] = m; assert.ok(m.wide <= 0, 'scrolls sideways'); if (!process.env.MEASURE) { assert.ok(m.chat / m.inner >= min, `the chat has ${m.chat} of ${m.inner} px`); assert.deepEqual(m.small, [], 'small controls'); }
  await box.fill(Array(12).fill('a long message line').join('\n')); await shot('long');
  const l = await p.evaluate(() => { const t = document.querySelector('.composer textarea').getBoundingClientRect(), s = document.querySelector('.send').getBoundingClientRect(), top = document.querySelector('.top').getBoundingClientRect(); return { t: Math.round(t.height), ok: s.bottom <= innerHeight && t.top >= top.bottom }; });
  out[width].long = l; assert.ok(l.ok, 'a long message pushes the send button or itself off the screen');
  await box.fill('');
  await p.locator('.model-btn').click(); await shot('picker'); const pk = await p.locator('.picker-list').evaluate((e) => Math.round(e.getBoundingClientRect().height)); out[width].picker = pk; await p.keyboard.press('Escape');
  await p.locator('.badge').first().click(); await p.getByRole('dialog').first().waitFor(); await shot('sheet');
  const d = await p.getByRole('dialog').first().evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= -1 && r.bottom <= innerHeight + 1; }); assert.ok(d, 'the sheet does not fit');
  assert.deepEqual(errors, []); await ctx.close();
}
try { await Promise.all([run(844, 390, 0.6), run(667, 375, 0.58), notices(844, 390), notices(667, 375)]); console.log('landscape: ok', browserName, JSON.stringify(out)); } catch (e) { console.log(JSON.stringify(out)); throw e; } finally { await b.close(); }
