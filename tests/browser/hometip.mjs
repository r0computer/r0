// NIGHT-1s (demo stack): in iPhone Safari (not from the Home Screen) the chat says once, after the first stored chat,
// that Safari deletes unvisited sites' data and how to add r0 to the Home Screen; dismissed, it stays away (also after a
// reload and another chat). Desktop and Chrome on iPhone never show it. Usage: node tests/browser/hometip.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.2 Mobile/15E148 Safari/604.1';
const CRIOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'; // explicit: in iPhone mode every context is an iPhone
const TIP = /Safari deletes r0's data on this iPhone after seven days.*tap Share, then Add to Home Screen\./;
const b = await chromium.launch();
async function chat(ua, viewport, touch) {
  const ctx = await b.newContext({ ...(ua ? { userAgent: ua } : {}), viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
  const send = async (q) => { const n = await p.locator('.msg.assistant .mverify').count(); await p.locator('.composer textarea').fill(q); await p.locator('.composer textarea').press('Control+Enter'); await p.waitForFunction((n) => document.querySelectorAll('.msg.assistant .mverify').length > n, n, { timeout: 60000 }); };
  return { ctx, p, errors, send };
}
// iPhone Safari
const A = await chat(IPHONE, { width: 390, height: 844 }, true);
assert.equal(await A.p.getByText(TIP).count(), 0, 'not before a chat is stored');
await A.send('hello');
await A.p.getByText(TIP).waitFor();
await A.p.locator('.home-tip').getByRole('button', { name: 'Dismiss' }).click();
await A.p.getByText(TIP).waitFor({ state: 'detached' });
await A.p.reload(); await A.p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
await A.send('again'); await A.p.waitForTimeout(500);
assert.equal(await A.p.getByText(TIP).count(), 0, 'dismissed stays dismissed');
// desktop and Chrome on iPhone: never
for (const [ua, vp, t] of [[DESKTOP, { width: 1280, height: 860 }, false], [CRIOS, { width: 390, height: 844 }, true]]) {
  const X = await chat(ua, vp, t);
  await X.send('hello'); await X.p.waitForTimeout(500);
  assert.equal(await X.p.getByText(TIP).count(), 0, 'no tip for ' + ua);
  assert.deepEqual(X.errors, []); await X.ctx.close();
}
assert.deepEqual(A.errors, []);
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, iphone: 'once, then dismissed for good', others: 'never' }));
