// NIGHT-1al (demo stack): r0 opened inside Instagram's own browser (iPhone and Android) says on the setup screen what can
// be lost there and how to open r0 in Safari / Chrome (Copy link; Android also Open in Chrome), setup still works, and the
// chat shows the same note once instead of the Home Screen tip, which cannot be followed there. Safari and Chrome on a
// phone never show it. Usage: node tests/browser/inapp.mjs <appUrl> [shots dir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const shots = process.argv[3]; if (shots) fs.mkdirSync(shots, { recursive: true });
const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const UA = {
  igIos: `${IOS} Mobile/15E148 Instagram 334.0.4.32.98 (iPhone15,2; iOS 19_2; en_US; en; scale=3.00; 1179x2556; 613404237)`,
  igAndroid: 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP4A.250105.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36 Instagram 360.0.0.30.109 Android (35/15; 420dpi; 1080x2424; Google; Pixel 9; tokay; tokay; en_US; 672535977)',
  safari: `${IOS} Version/19.2 Mobile/15E148 Safari/604.1`,
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
};
const NOTE = /You opened r0 inside Instagram's own browser\..*chats and credits would go with it\./;
const HOME = /Safari deletes r0's data/;
const b = await chromium.launch();
async function open(ua) {
  const ctx = await b.newContext({ userAgent: ua, viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  if (browserName === 'chromium') await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').waitFor();
  const send = async (q) => { const n = await p.locator('.msg.assistant .mverify').count(); await p.locator('.composer textarea').fill(q); await p.locator('.composer textarea').press('Control+Enter'); await p.waitForFunction((n) => document.querySelectorAll('.msg.assistant .mverify').length > n, n, { timeout: 60000 }); };
  const flat = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  return { ctx, p, errors, send, flat };
}
const res = {};
for (const [name, ua, android] of [['iphone', UA.igIos, false], ['android', UA.igAndroid, true]]) {
  const X = await open(ua);
  const box = X.p.locator('.inapp-box');
  await box.waitFor();
  const t = await box.innerText();
  assert.match(t.replace(/\n/g, ' '), NOTE);
  assert.match(t, android ? /open r0 in Chrome/ : /open r0 in Safari/);
  const chrome = box.getByRole('link', { name: 'Open in Chrome' });
  assert.equal(await chrome.count(), android ? 1 : 0, 'Open in Chrome only on Android');
  if (android) assert.match(await chrome.getAttribute('href'), /^intent:\/\/[^#]+\/#Intent;scheme=https?;package=com\.android\.chrome;S\.browser_fallback_url=[^;]+;end$/);
  // every button is a full tap target and the screen does not scroll sideways
  for (const el of await box.locator('.btn').all()) { const r = await el.boundingBox(); assert.ok(r.height >= 44, `tap target ${r.height}px`); }
  assert.ok(await X.flat(), 'no sideways scroll on setup');
  await box.getByRole('button', { name: 'Copy link' }).click();
  await box.getByText(/Copied: |Could not copy/).waitFor();
  if (browserName === 'chromium') assert.equal(await X.p.evaluate(() => navigator.clipboard.readText()), new URL(url).origin + '/');
  if (shots && browserName === 'chromium') await X.p.screenshot({ path: `${shots}/inapp-setup-${name}.png`, caret: 'initial', fullPage: true });
  // setup still works here, and the chat says it once (not the Home Screen tip), dismissed for good
  await X.p.getByText('Start without a lock').click();
  await X.p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
  assert.equal(await X.p.locator('.inapp-tip').count(), 0, 'not before a chat is stored');
  await X.send('hello');
  await X.p.locator('.inapp-tip').waitFor();
  assert.match((await X.p.locator('.inapp-tip').innerText()).replace(/\n/g, ' '), NOTE);
  assert.equal(await X.p.getByText(HOME).count(), 0, 'no Home Screen tip inside an app');
  assert.ok(await X.flat(), 'no sideways scroll in the chat');
  if (shots && browserName === 'chromium') await X.p.screenshot({ path: `${shots}/inapp-chat-${name}.png`, caret: 'initial' });
  await X.p.locator('.inapp-tip').getByRole('button', { name: 'Dismiss' }).click();
  await X.p.locator('.inapp-tip').waitFor({ state: 'detached' });
  await X.p.reload(); await X.p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
  await X.send('again'); await X.p.waitForTimeout(500);
  assert.equal(await X.p.locator('.inapp-tip').count(), 0, 'dismissed stays dismissed');
  assert.deepEqual(X.errors, []); await X.ctx.close();
  res[name] = 'note on setup + once in chat';
}
// Safari and Chrome on a phone: never
for (const ua of [UA.safari, UA.chromeAndroid]) {
  const X = await open(ua);
  await X.p.waitForTimeout(300);
  assert.equal(await X.p.locator('.inapp-box').count(), 0, 'no note for ' + ua);
  await X.p.getByText('Start without a lock').click();
  await X.p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
  await X.send('hello'); await X.p.waitForTimeout(500);
  assert.equal(await X.p.locator('.inapp-tip').count(), 0, 'no chat note for ' + ua);
  assert.deepEqual(X.errors, []); await X.ctx.close();
}
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, ...res, browsers: 'never' }));
