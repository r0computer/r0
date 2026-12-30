// NIGHT-1r (demo stack): the microphone fails in the ways phones make it fail, and the words say what to do: blocked
// for the site, busy with a call (used to say "No microphone found."), none there, and a browser that cannot record
// (apps' own browsers). 390 px phone. Usage: node tests/browser/micerror.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
await ctx.addInitScript(() => {
  // localStorage 'mic': the error name getUserMedia answers with, or 'none' for a browser without getUserMedia
  const how = localStorage.getItem('mic') ?? 'NotAllowedError';
  if (how === 'none') { Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { configurable: true, writable: true, value: undefined }); return; }
  Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { configurable: true, writable: true, value: async () => { throw new DOMException('fake', how); } });
});
const p = await ctx.newPage(); p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
const seen = {};
const cases = [
  ['NotAllowedError', 'Microphone access is blocked for this site. Allow the microphone in the browser\'s site settings, then tap the microphone again.'],
  ['NotReadableError', 'The microphone is in use by another app (a call or a recording). End that, then tap the microphone again.'],
  ['NotFoundError', 'No microphone found.'],
  ['none', 'This browser cannot record audio. If r0 opened inside another app, open it in your phone\'s own browser (Safari or Chrome) to use voice input.'],
];
let first = true;
for (const [how, text] of cases) {
  await p.evaluate((h) => localStorage.setItem('mic', h), how);
  if (!first) { await p.reload(); await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor(); }
  await p.getByRole('button', { name: 'Voice input' }).click();
  // the voice model's consent: once, or again where the browser keeps no download between loads (WebKit here)
  const start = p.getByRole('button', { name: 'Download and start' });
  await Promise.race([start.waitFor({ timeout: 8000 }).then(() => start.click()).catch(() => {}), p.getByText(text).waitFor({ timeout: 8000 }).catch(() => {})]);
  first = false;
  await p.getByText(text).waitFor({ timeout: 120000 });
  seen[how] = 'said';
}
assert.equal(await p.getByText('No microphone found.').count(), 0, 'the last case is not "no microphone"');
assert.deepEqual(errors, []);
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, seen }));
