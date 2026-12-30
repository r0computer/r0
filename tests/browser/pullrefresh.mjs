// NIGHT-1o (demo stack): on a phone the chat scrolls inside the page; pulling down at the top of a chat handed the gesture
// to the page, which Chrome on Android and Safari on iOS 15+ take as pull-to-refresh: a reload in the middle of an answer
// lost the stream and asked to unlock again. The page itself no longer overscrolls (html/body overscroll-behavior-y
// none) and the chat keeps its overscroll to itself. A real pull-to-refresh cannot be driven from here (it belongs to the
// browser's own interface), so this checks the computed styles that stop it, on a long chat at phone size.
// Usage: node tests/browser/pullrefresh.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium' ? true : undefined, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor(); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
for (let i = 0; i < 2; i++) { await p.locator('textarea').fill('essay test #times3'); await p.getByRole('button', { name: 'Send' }).tap(); await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 }); }
const s = await p.evaluate(() => {
  const msgs = document.querySelector('.msgs');
  return { html: getComputedStyle(document.documentElement).overscrollBehaviorY, body: getComputedStyle(document.body).overscrollBehaviorY, msgs: getComputedStyle(msgs).overscrollBehaviorY, chatScrolls: msgs.scrollHeight > msgs.clientHeight, docScrolls: document.scrollingElement.scrollHeight > innerHeight + 2 };
});
assert.ok(s.chatScrolls, 'the chat should be long enough to scroll');
assert.equal(s.docScrolls, false, 'the page itself scrolls');
assert.equal(s.html, 'none'); assert.equal(s.body, 'none'); assert.equal(s.msgs, 'contain');
// scrolling the chat itself still works
await p.locator('.msgs').evaluate((m) => { m.scrollTop = 0; });
await p.locator('.msgs').hover().catch(() => {});
await p.mouse.wheel(0, 400); await p.waitForTimeout(300);
assert.ok(await p.locator('.msgs').evaluate((m) => m.scrollTop > 0), 'the chat did not scroll');
assert.deepEqual(errors, []);
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, ...s }));
