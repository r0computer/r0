// U-textsize: the app follows the browser's text size (Chromium), the Settings choice applies at once and after a reload
// without a page-change warning, nothing is cut off, the model name stays readable at 320 px, and an arrow shows that
// more pills are out of sight. Usage: node tests/browser/textsize.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp';
const b = await chromium.launch();
const webkit = process.env.R0_BROWSER === 'webkit';
const size = (p) => p.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
const sideways = (p) => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
async function open(viewport, rootPx) {
  const ip = `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
  const c = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': ip } });
  const p = await c.newPage(); p.setDefaultTimeout(20000);
  if (rootPx) { const s = await c.newCDPSession(p); await s.send('Page.enable'); await s.send('Page.setFontSizes', { fontSizes: { standard: rootPx, fixed: 13 } }); }
  await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
  return p;
}
try {
  if (!webkit) {
    const p = await open({ width: 390, height: 844 }, 24);
    assert.equal(await size(p), 22.5, 'body text follows the browser text size (15 px at 16, 22.5 at 24)');
    assert.ok(await sideways(p) <= 0, 'no sideways scroll with 150% text');
    await p.screenshot({ path: `${out}/textsize-browser150.png`, caret: 'initial' });
    await p.context().close();
    const q = await open({ width: 390, height: 844 }, 32); // 200%, the size WCAG 1.4.4 asks for
    await q.locator('textarea').fill('Show formatting: explain what an enclave is.'); await q.locator('.send').click(); await q.locator('.meta').first().waitFor();
    const cut = await q.evaluate(() => [...document.querySelectorAll('button, a')].filter((e) => !e.closest('.opts-wrap, .drawer')).map((e) => ({ t: e.textContent, r: e.getBoundingClientRect() })).filter((x) => x.r.width && x.r.right > innerWidth + 1).map((x) => x.t));
    assert.deepEqual(cut, [], 'no control runs out of the screen at 200%');
    assert.ok(await q.locator('.model-name').evaluate((e) => e.clientWidth) >= 60, 'the model name can still be read');
    await q.screenshot({ path: `${out}/textsize-browser200.png`, caret: 'initial' });
    await q.context().close();
  }
  { // the setting, on a phone
    const p = await open({ width: 390, height: 844 });
    assert.equal(await size(p), 15);
    await p.getByLabel('Menu', { exact: true }).click(); await acctItem(p, 'Settings');
    await p.getByRole('button', { name: /Text size/ }).click();
    await p.getByRole('option', { name: 'Larger' }).click();
    assert.equal(await size(p), 19.5, 'applies at once');
    await p.screenshot({ path: `${out}/textsize-setting.png`, caret: 'initial' });
    await p.reload(); await p.locator('.model-name').waitFor();
    assert.equal(await size(p), 19.5, 'kept after a reload');
    assert.ok(await sideways(p) <= 0, 'no sideways scroll');
    assert.equal(await p.getByText(/changed this page|page was changed/i).count(), 0, 'not reported as a change from outside');
    // the arrow: there while pills are out of sight, gone at the end
    const last = p.locator('.opts-row > *').last(), arrow = p.locator('.opts-more');
    await arrow.waitFor();
    for (let i = 0; i < 6 && await arrow.count(); i++) { await arrow.click(); await p.waitForTimeout(500); }
    assert.equal(await arrow.count(), 0, 'no arrow at the end');
    const box = await last.boundingBox(); assert.ok(box.x + box.width <= 390, 'the last pill can be seen');
    await p.locator('textarea').fill('Show formatting: explain what an enclave is.'); await p.locator('.send').click(); await p.locator('.meta').first().waitFor();
    assert.ok(await sideways(p) <= 0);
    await p.screenshot({ path: `${out}/textsize-answer130.png`, caret: 'initial' });
    await p.context().close();
  }
  { // small phone: the price gives way to the name
    const p = await open({ width: 320, height: 568 });
    const w = await p.locator('.model-name').evaluate((e) => e.clientWidth);
    assert.ok(w >= 40, `model name has room at 320 px (${w})`);
    assert.equal(await p.locator('.model-btn-price').isVisible(), false);
    await p.screenshot({ path: `${out}/textsize-320.png`, caret: 'initial' });
    await p.context().close();
  }
  { // desktop: everything fits, no arrow
    const p = await open({ width: 1280, height: 820 });
    assert.equal(await p.locator('.opts-more').count(), 0);
    assert.equal(await p.locator('.model-btn-price').isVisible(), true);
    const r = await p.evaluate(() => { const a = document.querySelector('.opts-row').getBoundingClientRect(), c = document.querySelector('.composer .row').getBoundingClientRect(); return [a.left - c.left, a.right - c.right]; });
    assert.ok(Math.abs(r[0]) < 2 && Math.abs(r[1]) < 2, `pill row lines up with the message box (${r})`);
    await p.context().close();
  }
  console.log('textsize ok');
} finally { await b.close(); }
