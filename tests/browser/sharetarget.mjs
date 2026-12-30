// NIGHT-1u (demo stack, real service worker): "Share → r0". The system share sheet posts to /share-target as a form;
// the worker takes it (the server never sees it), the app opens with the text in the message box and the file
// attached, nothing is sent by itself, and ?share=1 leaves the address. A second load has nothing; a share the worker
// lost says so. Usage: node tests/browser/sharetarget.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); p.setDefaultTimeout(30000);
const errors = [], serverSaw = []; p.on('pageerror', (e) => errors.push(String(e)));
ctx.on('request', (r) => { if (r.url().includes('share-target') && r.method() === 'POST') serverSaw.push(r); });
await p.goto(url); await p.evaluate(() => localStorage.setItem('r0-sw-local', '1')); await p.reload();
await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
await p.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 30000 }).catch(async () => { await p.reload(); await p.waitForFunction(() => navigator.serviceWorker?.controller); });
if (browserName === 'webkit') { // Safari has no Web Share Target (the system never offers r0); a stray ?share=1 only says so
  await p.goto(url + '?share=1'); await p.getByText('The shared item did not reach r0').waitFor();
  assert.deepEqual(errors, []); await b.close(); console.log('sharetarget: all passed (webkit: no share targets in Safari, the lost-share note only)'); process.exit(0);
}
const msgs = await p.locator('.msg').count();
// what Android's share sheet does: a multipart POST navigation to the share_target action (from a blank page here: the
// app's own CSP rightly allows no forms, and the system's share does not come from inside the page)
await p.goto('about:blank');
await p.evaluate((base) => {
  const f = document.createElement('form'); f.method = 'post'; f.enctype = 'multipart/form-data'; f.action = base + 'share-target';
  for (const [k, v] of [['title', 'Shared page'], ['text', 'Summarise this https://example.org/a'], ['url', 'https://example.org/a']]) { const i = document.createElement('input'); i.name = k; i.value = v; f.appendChild(i); }
  const fi = document.createElement('input'); fi.type = 'file'; fi.name = 'files'; fi.id = 'sharefile'; f.appendChild(fi); document.body.appendChild(f);
}, url);
await p.setInputFiles('#sharefile', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('shopping list: milk') });
await Promise.all([p.waitForURL((u) => u.protocol.startsWith('http') && !u.pathname.includes('share-target')), p.evaluate(() => document.querySelector('form').submit())]);
await p.locator('.composer textarea').waitFor();
await p.waitForFunction(() => document.querySelector('.composer textarea')?.value.includes('Summarise'), null, { timeout: 30000 });
assert.equal(await p.locator('.composer textarea').inputValue(), 'Shared page\nSummarise this https://example.org/a');
await p.getByText('notes.txt').first().waitFor();
assert.ok(!new URL(p.url()).search.includes('share'), 'the address keeps ?share=1: ' + p.url());
assert.ok(serverSaw.length >= 1, 'the share was not posted');
for (const r of serverSaw) { const res = await r.response(); assert.ok(res && res.fromServiceWorker() && res.status() === 303, 'the share reached the server: ' + res?.status()); }
await p.waitForTimeout(800); assert.equal(await p.locator('.msg').count(), msgs, 'something was sent by itself');
// the worker gave it once: a load with ?share=1 again finds nothing and says so
await p.goto(url + '?share=1'); await p.getByText('The shared item did not reach r0').waitFor();
assert.deepEqual(errors, []);
await b.close();
console.log(`sharetarget: all passed (${browserName})`);
