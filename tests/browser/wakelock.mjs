// NIGHT-1t (demo stack): while an answer comes in, the page holds a screen wake lock so a phone does not lock and
// suspend the stream; it is given back when the answer ends, taken again if the page comes back mid-answer, and a
// browser without Wake Lock (or one that refuses) chats as before. Usage: node tests/browser/wakelock.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
/** mode: 'ok' (a fake lock that logs), 'refuse', 'none' (no navigator.wakeLock). */
async function chat(mode) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.addInitScript((mode) => {
    window.__wl = [];
    const define = (v) => Object.defineProperty(Navigator.prototype, 'wakeLock', { configurable: true, get: () => v });
    if (mode === 'none') define(undefined);
    else define({ request: async (t) => {
      if (mode === 'refuse') throw new DOMException('refused', 'NotAllowedError');
      const s = { type: t, released: false, release: async () => { s.released = true; window.__wl.push('free'); } };
      window.__wl.push('take'); window.__held = s; return s;
    } });
  }, mode);
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
  return { ctx, p, errors };
}
const send = async (p, q) => { await p.locator('.composer textarea').fill(q); await p.locator('.composer textarea').press('Control+Enter'); };
const answers = (p) => p.locator('.msg.assistant .mverify').count();

// a lock while the answer comes in, given back after
const A = await chat('ok');
assert.deepEqual(await A.p.evaluate(() => window.__wl), [], 'no lock before a message');
await send(A.p, 'hello');
await A.p.waitForFunction(() => window.__wl.includes('take'));
await A.p.waitForFunction(() => document.querySelectorAll('.msg.assistant .mverify').length >= 1, null, { timeout: 60000 });
await A.p.waitForFunction(() => window.__wl.at(-1) === 'free');
assert.deepEqual(await A.p.evaluate(() => window.__wl), ['take', 'free']);
// mid-answer the page is hidden (the browser drops the lock) and comes back: taken again, then given back
await A.p.route('**/api/**', async (r) => { if (/chat|relay|ohttp/.test(r.request().url())) await new Promise((x) => setTimeout(x, 2500)); await r.fallback(); });
const n = await answers(A.p);
await send(A.p, 'again');
await A.p.waitForFunction(() => window.__wl.filter((x) => x === 'take').length === 2);
const held = await A.p.evaluate(() => {
  window.__held.released = true; // what the browser does when the page is hidden
  const vis = (v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); };
  vis('hidden'); vis('visible'); return window.__wl.slice();
});
await A.p.waitForFunction((n) => document.querySelectorAll('.msg.assistant .mverify').length > n, n, { timeout: 60000 });
await A.p.waitForFunction(() => window.__wl.at(-1) === 'free');
const log = await A.p.evaluate(() => window.__wl);
assert.equal(log.filter((x) => x === 'take').length, 3, 'taken again when the page came back mid-answer: ' + JSON.stringify({ held, log }));
assert.equal(log.filter((x) => x === 'free').length, 2, JSON.stringify(log)); // the dropped one is not released twice
assert.deepEqual(A.errors, []); await A.ctx.close();

// refused or missing: chats as before
for (const mode of ['refuse', 'none']) {
  const X = await chat(mode); await send(X.p, 'hello');
  await X.p.waitForFunction(() => document.querySelectorAll('.msg.assistant .mverify').length >= 1, null, { timeout: 60000 });
  assert.deepEqual(X.errors, [], mode); await X.ctx.close();
}
await b.close();
console.log(`wakelock: all passed (${browserName})`);
