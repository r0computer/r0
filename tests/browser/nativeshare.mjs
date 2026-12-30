// NIGHT-1q (demo stack): on a phone with a share sheet (navigator.share), a shared answer goes to another app in one
// tap: "Share…" beside Copy link (the link), "Share file…" beside Save file (the answer with its proof), and "Share…"
// on the page that opened such a link. Closing the sheet says nothing; a sheet that fails says to copy instead. A device
// without a share sheet shows no such button. Usage: node tests/browser/nativeshare.mjs <appUrl>
import { moreAction } from './_look.mjs';
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const xff = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
async function phone(withShare) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': xff() } });
  await ctx.addInitScript((withShare) => {
    window.__shared = []; window.__mode = 'ok';
    if (!withShare) { try { delete Navigator.prototype.share; delete Navigator.prototype.canShare; } catch { /* none */ } Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); return; }
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d) => !!d && (typeof d.url === 'string' || (Array.isArray(d.files) && d.files.every((f) => f instanceof File && f.name))) });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => {
      if (window.__mode === 'cancel') throw new DOMException('closed', 'AbortError');
      if (window.__mode === 'fail') throw new DOMException('no', 'NotAllowedError');
      window.__shared.push({ title: d.title, url: d.url, files: (d.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })) });
    } });
  }, withShare);
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  return { ctx, p, errors };
}
async function answer(p) {
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
  await p.locator('.composer textarea').fill('What is the capital of France?');
  await p.locator('.composer textarea').press('Control+Enter');
  await p.locator('.msg.assistant .mverify').first().waitFor({ timeout: 60000 });
  await moreAction(p, /^Share/); // APP-look: Share is in the answer's More menu
  const sheet = p.locator('.sheet[aria-label="Share answer"]'); await sheet.waitFor();
  return sheet;
}

// 1. A phone with a share sheet
const A = await phone(true);
let sheet = await answer(A.p);
await sheet.locator('.share-proof input').uncheck();
await sheet.getByRole('button', { name: /Make link with the answer/ }).click();
const link = await sheet.locator('.share-link').inputValue();
await sheet.getByRole('button', { name: 'Share…' }).click();
await A.p.waitForFunction(() => window.__shared.length === 1);
const s1 = (await A.p.evaluate(() => window.__shared))[0];
assert.equal(s1.url, link); assert.equal(s1.title, 'r0 · shared answer'); assert.deepEqual(s1.files, []);
assert.equal(await sheet.getByText(/Could not open the share sheet/).count(), 0);
// closed on purpose: no sentence; a failing sheet: say to copy instead
await A.p.evaluate(() => { window.__mode = 'cancel'; });
await sheet.getByRole('button', { name: 'Share…' }).click(); await A.p.waitForTimeout(300);
assert.equal(await sheet.getByText(/Could not open the share sheet/).count(), 0);
await A.p.evaluate(() => { window.__mode = 'fail'; });
await sheet.getByRole('button', { name: 'Share…' }).click();
await sheet.getByText('Could not open the share sheet. Copy the link instead.').waitFor();
await A.p.evaluate(() => { window.__mode = 'ok'; });
// with the proof: the file goes to the share sheet as a file
await sheet.locator('.share-proof input').check();
await sheet.getByRole('button', { name: /Make link with the answer/ }).click();
await sheet.getByRole('button', { name: 'Share file…' }).click();
await A.p.waitForFunction(() => window.__shared.length === 2);
const s2 = (await A.p.evaluate(() => window.__shared))[1];
assert.equal(s2.files.length, 1); assert.match(s2.files[0].name, /\.json$/); assert.ok(s2.files[0].size > 500, 'the file has the proof');
// 2. The page that opened the link offers Share… too
const V = await phone(true);
await V.p.goto(link);
await V.p.getByRole('button', { name: 'Share…' }).click();
await V.p.waitForFunction(() => window.__shared.length === 1);
assert.equal((await V.p.evaluate(() => window.__shared))[0].url, link);
// 3. A device without a share sheet: Copy link only
const N = await phone(false);
sheet = await answer(N.p);
await sheet.locator('.share-proof input').uncheck();
await sheet.getByRole('button', { name: /Make link with the answer/ }).click();
await sheet.getByRole('button', { name: 'Copy link' }).waitFor();
assert.equal(await sheet.getByRole('button', { name: /^Share/ }).count(), 0);
for (const x of [A, V, N]) { assert.deepEqual(x.errors, []); await x.ctx.close(); }
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, shared: ['link', 'file', 'viewer'], none: 'no button without a share sheet' }));
