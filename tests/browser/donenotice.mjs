// NIGHT-1v (demo stack, real service worker, Chromium): Settings > "Answer ready notice" asks for permission; an answer
// that ends while r0 is hidden shows "Your answer is ready." through the worker, with none of the answer's text; one
// that ends on screen shows nothing. WebKit: Playwright has no notification permission there; the setting renders.
// Usage: node tests/browser/donenotice.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import { settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ...(browserName === 'chromium' ? { permissions: ['notifications'] } : {}), extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
await ctx.addInitScript(() => { // what reaches the system: every notice the page asks the worker (or the page) to show
  // headless Chromium answers requestPermission() with 'granted' but keeps Notification.permission at 'denied'; a real
  // browser reports what was granted, so the page sees that here
  if (typeof Notification === 'undefined') return;
  let granted = false; const req = Notification.requestPermission.bind(Notification);
  Notification.requestPermission = async () => { const r = await req(); granted = r === 'granted'; return r; };
  Object.defineProperty(Notification, 'permission', { configurable: true, get: () => (granted ? 'granted' : 'default') });
  window.__shown = []; const orig = ServiceWorkerRegistration.prototype.showNotification;
  ServiceWorkerRegistration.prototype.showNotification = function (t, o) { window.__shown.push([t, o?.body]); return orig.call(this, t, o).catch(() => {}); }; // headless Chromium cannot display it; the call is what r0 controls
});
if (browserName === 'chromium') await ctx.grantPermissions(['notifications'], { origin: new URL(url).origin });
const p = await ctx.newPage(); p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url); await p.evaluate(() => localStorage.setItem('r0-sw-local', '1')); await p.reload();
await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
await p.waitForFunction(() => navigator.serviceWorker?.controller).catch(async () => { await p.reload(); await p.waitForFunction(() => navigator.serviceWorker?.controller); });
// APP-look: Settings > Tell me when one is ready (the row's name opens its page; the page's title is the row's name)
await p.getByRole('button', { name: 'Menu', exact: true }).click(); await settingsPage(p, 'Tell me when one is ready');
await p.getByRole('heading', { name: 'Tell me when one is ready' }).waitFor();
const box = p.getByLabel('Tell me when an answer is ready while r0 is in the background');
if (browserName === 'webkit') { await p.getByText(/Tell me when an answer is ready|This browser cannot show notices/).first().waitFor(); assert.deepEqual(errors, []); await b.close(); console.log('donenotice: all passed (webkit: the setting renders; Safari outside an installed app has no notices)'); process.exit(0); }
await box.check(); await p.getByText('On. The notice says only that an answer is ready, never what it says.').waitFor();
await p.keyboard.press('Escape');
const shown = () => p.evaluate(() => window.__shown);
const vis = (v) => p.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, v);
const send = async (q) => { const n = await p.locator('.msg.assistant .mverify').count(); await p.locator('.composer textarea').fill(q); await p.locator('.composer textarea').press('Control+Enter'); return n; };
// on screen: nothing
let n = await send('first'); await p.waitForFunction((n) => document.querySelectorAll('.msg.assistant .mverify').length > n, n, { timeout: 60000 }); await p.waitForTimeout(500);
assert.deepEqual(await shown(), [], 'a notice while on screen');
// in the background: the notice, without the answer's text
n = await send('second secret question'); await vis('hidden');
await p.waitForFunction((n) => document.querySelectorAll('.msg.assistant .mverify').length > n, n, { timeout: 60000 });
await p.waitForFunction(() => window.__shown.length > 0, null, { timeout: 10000 });
const pairs = await shown(), bodies = pairs.map((x) => x[1]); assert.deepEqual(pairs, [['r0', 'Your answer is ready.']]);
const answer = await p.locator('.msg.assistant').last().innerText(); assert.ok(!bodies[0].includes(answer.slice(0, 20)) && !bodies[0].includes('secret'));
assert.deepEqual(errors, []);
await b.close();
console.log(`donenotice: all passed (${browserName})`);
