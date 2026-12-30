// NIGHT-1k (demo stack): a phone user leaves the app while an answer is being written, and the phone closes the
// connection (iOS does this to pages in the background; the stream then fails with "Load failed"). The kept part must
// not say "r0 could not be reached. Check your connection": r0 was reached and the connection is fine. It says the
// connection closed while r0 was in the background, keeps the part, offers Continue, and Continue gets the rest. The
// same cut with the page in view says the connection ended before the answer was complete.
// Usage: node tests/browser/bgdrop.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); p.setDefaultTimeout(20000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
// The relay's answer stream fails with the browser's own words when window.__cut is set, as a socket closed by the OS.
await p.addInitScript(() => {
  const of = window.fetch.bind(window);
  window.fetch = async (...a) => {
    const r = await of(...a);
    if (!/\/api\/relay/.test(String(a[0]?.url ?? a[0])) || !r.body) return r;
    const rd = r.body.getReader();
    const cut = (c) => { c.error(new TypeError('Load failed')); rd.cancel().catch(() => {}); };
    return new Response(new ReadableStream({ async pull(c) {
      if (window.__cut) return cut(c);
      const x = await Promise.race([rd.read(), new Promise((res) => { const t = setInterval(() => { if (window.__cut) { clearInterval(t); res('cut'); } }, 30); })]);
      if (x === 'cut') return cut(c);
      if (x.done) c.close(); else c.enqueue(x.value);
    } }), { status: r.status, statusText: r.statusText, headers: r.headers });
  };
});
const setHidden = (hidden) => p.evaluate((h) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  document.dispatchEvent(new Event('visibilitychange'));
  dispatchEvent(new Event(h ? 'pagehide' : 'pageshow'));
}, hidden);
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free')));
const box = p.locator('.composer textarea');
const last = () => p.locator('.msg.assistant').last();

async function cutWhile(hidden, ask) {
  const n = await p.locator('.msg.assistant').count();
  await box.fill(ask); await p.locator('.send').click();
  await p.waitForFunction((k) => document.querySelectorAll('.msg.assistant').length > k && /Your message had/.test(document.querySelectorAll('.msg.assistant')[k].textContent ?? ''), n);
  if (hidden) await setHidden(true);
  await p.evaluate(() => { window.__cut = true; });
  await p.waitForTimeout(800);
  await p.evaluate(() => { window.__cut = false; });
  if (hidden) await setHidden(false);
  await last().locator('.error').waitFor();
  return (await last().locator('.error').innerText()).trim();
}

// 1) left the app mid-answer
const bg = await cutWhile(true, 'essay test #times2 #rate20');
assert.match(bg, /^The connection closed while r0 was in the background \(phones close the connections of apps you leave\)\. The part above is kept\.\s+Continue$/, bg);
assert.doesNotMatch(bg, /could not be reached|check your connection/i);
assert.match(await last().innerText(), /This is demo mode/, 'the part that arrived is kept');
assert.equal(await p.locator('.msg.assistant').count(), 1, 'no second answer from another provider');
// Continue gets the rest
await last().locator('.error button.link', { hasText: 'Continue' }).click();
await p.locator('.send').filter({ hasText: /Send/ }).or(p.locator('.send[aria-label="Send"]')).first().waitFor({ timeout: 60000 });
await p.waitForFunction(() => !document.querySelector('.msg.assistant:last-of-type .error'), null, { timeout: 60000 }).catch(() => {});
assert.equal(await last().locator('.error').count(), 0, 'Continue finished without an error');

// 2) the same cut with the page in view (a tunnel, a lift)
const fg = await cutWhile(false, 'essay test #rate20');
assert.match(fg, /^The connection ended before the answer was complete\. Check your connection and try again\. The part above is kept\.\s+Continue$/, fg);
assert.deepEqual(errors, []);
console.log('ok', browserName);
await b.close();
