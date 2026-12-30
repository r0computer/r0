// NIGHT-1m (demo stack): a phone user opens a shared r0 link inside a social or messaging app. Its in-app browser has
// no clipboard API (or refuses it). Tapping Copy answer still copies, the older way, and says so; when that way is
// blocked too, r0 says it could not copy and how to copy by hand, instead of doing nothing.
// Usage: node tests/browser/copyfallback.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
async function run(blockOld) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.addInitScript((blockOld) => {
    // the in-app browser: no clipboard API; the copy command copies the selection (recorded) unless blocked
    Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined, configurable: true });
    window.__copied = [];
    document.execCommand = function (c) {
      if (c !== 'copy' || blockOld) return false;
      const a = document.activeElement;
      window.__copied.push(a && 'value' in a ? a.value.slice(a.selectionStart, a.selectionEnd) : String(getSelection()));
      return true;
    };
  }, blockOld);
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor(); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
  await p.locator('textarea').fill('Say something short');
  await p.locator('.send').click();
  const copyBtn = p.locator('.msg.assistant').first().getByRole('button', { name: 'Copy answer' });
  await copyBtn.waitFor({ timeout: 60000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  await copyBtn.tap();
  if (!blockOld) {
    await p.getByText(/copied\. The clipboard is outside r0's protection/).first().waitFor({ timeout: 5000 });
    const got = await p.evaluate(() => window.__copied);
    assert.equal(got.length, 1, 'one copy');
    assert.match(got[0], /demo mode/, 'copied the answer (as written, with its markdown)');
    assert.equal(await p.locator('textarea[aria-hidden="true"]').count(), 0, 'no field left in the page');
    assert.equal(await p.getByText(/did not let r0 copy/).count(), 0);
    assert.equal(await p.getByText(/changed by something other than r0|page was changed/i).count(), 0, 'page watch quiet');
  } else {
    await p.getByText(/This browser did not let r0 copy\. Press and hold the text to copy it/).first().waitFor({ timeout: 5000 });
    assert.equal(await p.getByText(/copied\. The clipboard is outside/).count(), 0, 'no copied note');
    await p.screenshot({ path: `/tmp/r0t/copyblocked-${browserName}.png` });
  }
  assert.deepEqual(errors, []);
  await ctx.close();
  return blockOld ? { blockedNote: true } : { fallbackCopied: true };
}
const r1 = await run(false);
const r2 = await run(true);
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, ...r1, ...r2 }));
