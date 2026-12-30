// E2E (demo stack), NIGHT-1aq (with narrow.mjs, NIGHT-1ad): a phone narrower than 360 px (iPhone SE or Display Zoom at 320, a folding phone's cover
// screen at 280). No screen scrolls sideways, and the message box is not squeezed by the attach and voice buttons (it was
// 100 px wide at 280 and 140 px at 320). APP-look: the text has the box's full width; plus, voice and Send sit under it.
// Usage: node tests/browser/composernarrow.mjs <appUrl> <outDir>    (R0_DEVICE=iphone runs WebKit)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/';
const out = process.argv[3] ?? '/tmp/r0-composernarrow';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const sideways = (p, W, where) => p.evaluate(() => document.scrollingElement.scrollWidth).then((sw) => assert.ok(sw <= W, `${where} at ${W} px scrolls sideways (${sw} px)`));
for (const W of [280, 320, 360]) {
  const ctx = await b.newContext({ viewport: { width: W, height: 640 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${W % 250}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await sideways(p, W, 'intro');
  await p.getByText('Skip intro').click();
  await sideways(p, W, 'setup');
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await sideways(p, W, 'chat');
  // APP-look: one box, the text on its own line at the top, below it one row: plus, chips, microphone, Send. The text is
  // never squeezed by the buttons, at any width, and the row stays inside the screen.
  const r = await p.evaluate(() => {
    const q = (s) => document.querySelector(`.composer ${s}`).getBoundingClientRect();
    return { box: q('textarea'), send: q('.send'), attach: q('.plus'), voice: q('.voice-btn') };
  });
  const same = (a, c) => Math.abs(a.top + a.height / 2 - (c.top + c.height / 2)) < 4;
  assert.ok(same(r.attach, r.send) && same(r.voice, r.send), `${W}: plus, voice and Send share one line`);
  assert.ok(r.box.width >= W - 90, `${W}: the message box is ${Math.round(r.box.width)} px, too narrow`);
  assert.ok(r.attach.top >= r.box.bottom - 1 && r.voice.top >= r.box.bottom - 1 && r.send.top >= r.box.bottom - 1, `${W}: the buttons sit under the text`);
  assert.ok(r.send.right <= W && r.attach.left >= 0, `${W}: the row stays inside the screen`);
  const box = p.locator('.composer textarea');
  await box.fill('Hello from a narrow phone');
  await box.press('Control+Enter');
  await p.locator('.msg.assistant').first().waitFor({ timeout: 30000 });
  await p.waitForTimeout(1500);
  await sideways(p, W, 'answer');
  await p.screenshot({ path: `${out}/narrow-${W}.png` });
  await ctx.close();
}
assert.deepEqual(errors, []);
await b.close();
console.log('composernarrow ok');
