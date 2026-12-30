// NIGHT-1c: a new user whose connection drops while the free credits are asked for. Before: "You are out of credits."
// (wrong: the claim got no answer) and a message sent then said the same; the claim was asked again only each minute
// or on the 'online' event (a weak connection that never goes offline does not fire it). Now: a plain "not arrived yet"
// notice with Try now, the same sentence on a message (nothing sent), and a new try every 10 s.
// usage: node tests/browser/freewait.mjs <app url> [out dir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0t-freewait'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
async function run(kind) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  let blocked = true, claims = 0;
  await p.route('**/credits/free', (r) => { claims++; return blocked ? r.abort('internetdisconnected') : r.continue(); });
  await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  const notice = p.locator('.chip.notice', { hasText: 'have not arrived yet' });
  await notice.waitFor({ timeout: 60000 });
  assert.equal(await p.getByText('You are out of credits.', { exact: true }).count(), 0, 'out-of-credits notice while the claim waits');
  if (browserName === 'chromium') await p.screenshot({ path: `${out}/${kind}-notice.png`, caret: 'initial' });
  // A message sent now says the same, and nothing was sent.
  const box = p.getByLabel('Message', { exact: true });
  await box.fill('hello'); await p.locator('.send').click();
  await p.locator('.msg .error, [class*=error]').filter({ hasText: 'have not arrived yet' }).first().waitFor({ timeout: 30000 });
  assert.equal(await p.getByText('You are out of credits.', { exact: false }).count(), 0, 'message error says out of credits');
  const before = claims;
  if (kind === 'offline') { await ctx.setOffline(true); blocked = false; await p.waitForTimeout(500); await ctx.setOffline(false); }
  else blocked = false; // weak connection back: no 'online' event, the 10 s retry must find it
  const t0 = Date.now();
  await p.getByText(/Your 20 free credits for today are here\./).waitFor({ timeout: kind === 'offline' ? 8000 : 15000 });
  const s = (Date.now() - t0) / 1000;
  await p.locator('.acct-credits[data-credits="20"]').waitFor({ state: 'attached', timeout: 5000 }); // APP-look: the balance at the foot of the menu
  assert.equal(await notice.count(), 0, 'notice stays after the credits arrived');
  assert.ok(claims > before);
  assert.deepEqual(errors, []);
  await ctx.close();
  return { kind, arrivedS: s, claims };
}
// NIGHT-1d: a message sent while the connection is weak fails, and r0 cannot know whether the gateway got it; its credit
// was asked about only on the next minute's round (up to about 75 s). Now every 10 s from 15 s after the failure.
async function doubt() {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  let blocked = false;
  await p.route(/\/(relay|ohttp|v1)\b|\/api\/(?!credits\/free)/, (r) => blocked ? r.abort('internetdisconnected') : r.continue());
  await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.acct-credits[data-credits="20"]').waitFor({ state: 'attached', timeout: 60000 }); // APP-look: the balance at the foot of the menu
  await p.locator('.badge').filter({ hasText: /Demo/ }).waitFor({ timeout: 30000 });
  blocked = true;
  const box = p.getByLabel('Message', { exact: true }); await box.fill('hello'); await p.locator('.send').click();
  await p.getByRole('button', { name: 'Try again' }).first().waitFor({ timeout: 60000 });
  const t0 = Date.now(); blocked = false;
  await p.getByText(/1 credit returned/).waitFor({ timeout: 32000 });
  await p.locator('.acct-credits[data-credits="20"]').waitFor({ state: 'attached', timeout: 5000 }); // APP-look: the balance at the foot of the menu
  assert.deepEqual(errors, []); await ctx.close();
  return { kind: 'doubt', backS: (Date.now() - t0) / 1000 };
}
const res = [await run('weak'), await run('offline'), await doubt()];
console.log(JSON.stringify({ ok: true, browser: browserName, res }));
await b.close();
