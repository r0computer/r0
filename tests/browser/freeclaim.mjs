// U-freeclaim: the answer to the day's free credits is lost on the first visit (weak connection, or a reload at that
// moment). The same claim is sent again and the credits arrive; before, the gateway had counted them and they were gone.
// Usage: node tests/browser/freeclaim.mjs <app url>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/';
const b = await chromium.launch();
for (const how of ['same page', 'reload']) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  const bodies = [], codes = []; let lose = how === 'reload' ? 2 : 1; // with a reload: the second try on the first page is lost too
  await ctx.route('**/api/credits/free', async (r) => {
    bodies.push(r.request().postData());
    const a = await r.fetch(); codes.push(a.status()); // it reaches the gateway, which counts it
    if (lose-- > 0) return r.abort();
    return r.fulfill({ response: a });
  });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  if (how === 'reload') { for (let i = 0; i < 60 && bodies.length < 2; i++) await p.waitForTimeout(100); await p.waitForTimeout(300); await p.reload(); }
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free')));
  assert.equal(bodies.length, how === 'reload' ? 3 : 2);
  assert.ok(bodies.every((x) => x === bodies[0]), 'the same blinded requests each time');
  assert.ok(codes.every((c) => c === 200), codes.join());
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
  await p.locator('.composer textarea').fill('Hello there'); await p.locator('.send').click();
  await p.locator('.msg.assistant .receipt-act').first().waitFor(); // paid for with these credits (APP-look: the answer's Receipt)
  assert.deepEqual(errors, []);
  console.log('ok', browserName, how);
  await ctx.close();
}
await b.close();
