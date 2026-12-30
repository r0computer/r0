// E2E (demo stack): U-offline. Offline is said on screen and a message is held with its text; back online everything works
// without a reload; a start without a connection recovers by itself; a check that could not run is not called a failed one.
// Usage: node tests/browser/offline.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-offline';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const ip = () => ({ 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` });
async function start() {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: ip() });
  const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).first().waitFor({ timeout: 30000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')));
  return { ctx, p, box: p.locator('.composer textarea'), notice: p.locator('.notices .notice.offline') }; // APP-look: offline is the first notice above the box
}
async function held() {
  const { ctx, p, box, notice } = await start();
  await ctx.setOffline(true); await notice.waitFor({ timeout: 5000 });
  await p.screenshot({ path: `${out}/offline.png`, caret: 'initial' });
  await box.fill('hello from the train'); await p.locator('.send').click(); await p.getByText('Your text stays in the box').first().waitFor();
  assert.equal(await box.inputValue(), 'hello from the train'); assert.equal(await p.locator('.user-text').count(), 0);
  await ctx.setOffline(false); await notice.waitFor({ state: 'hidden', timeout: 5000 });
  await p.locator('.send').click(); await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  assert.equal(await p.locator('.msg.assistant .error').count(), 0);
  await ctx.setOffline(true); await notice.waitFor(); // a new try offline keeps the answer as it is
  await p.getByRole('button', { name: 'Regenerate answer' }).click(); await p.waitForTimeout(400);
  assert.equal(await p.getByRole('button', { name: 'Copy answer' }).count(), 1); assert.equal(await p.locator('.kept-chip').count(), 0);
  await ctx.close();
}
async function unreachable() { // the browser says online, but r0 does not answer
  const { ctx, p, box } = await start();
  await p.route('**/api/relay', (r) => r.abort()); await p.reload(); await box.waitFor();
  await p.locator('.badge').filter({ hasText: 'Not checked' }).waitFor({ timeout: 20000 });
  await box.fill('hi'); await p.locator('.send').click(); await p.locator('.msg.assistant .error').waitFor({ timeout: 20000 });
  // APP-look: an answer's check state is no longer a pill with words; it is in the answer's row (text or spoken label)
  const ans = p.locator('.msg.assistant');
  const t = (await ans.innerText()) + '\n' + (await ans.locator('[aria-label]').evaluateAll((es) => es.map((e) => e.getAttribute('aria-label')).join('\n')));
  assert.match(t, /nothing was sent/); assert.match(t, /Not checked: r0 could not be reached/); assert.doesNotMatch(t, /model answered|blocked/);
  await p.screenshot({ path: `${out}/unreachable.png`, caret: 'initial' });
  await ctx.close();
}
async function coldStart() { // first load of the app without its configuration, then the connection comes back
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: ip() });
  const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(String(e)));
  let down = true; await p.route('**/api/config', (r) => (down ? r.abort() : r.continue()));
  await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 10000 });
  await p.getByRole('button', { name: 'Try again' }).click(); await p.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 10000 }); // still down
  down = false; await p.evaluate(() => dispatchEvent(new Event('online')));
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).first().waitFor({ timeout: 30000 });
  await ctx.close();
}
await Promise.all([held(), unreachable(), coldStart()]);
await b.close();
assert.deepEqual(errors, []);
console.log(`offline OK (${browserName})`);
