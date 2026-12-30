// SA-sharedip: free credits are counted per network address. A first-time visitor behind an address someone else used
// today (phone network, office, VPN) was refused silently at start and then told "You are out of credits" although
// this device never had any. Now the notice says why, the refusal is remembered for the day (reloads do not ask again)
// and the Credits screen's button shows the gateway's sentence about shared addresses.
// Usage: node tests/browser/sharedip.mjs <app url> [screenshot dir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/', shots = process.argv[3];
const ip = `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const visit = async () => {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': ip } });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  const codes = []; p.on('response', (r) => { if (r.url().endsWith('/api/credits/free')) codes.push(r.status()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free')));
  return { ctx, p, errors, codes };
};
// First device on the address: gets today's credits.
const one = await visit();
assert.deepEqual(one.codes, [200]);
await one.p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
assert.equal(await one.p.getByText(/network address were already taken/).count(), 0);
await one.ctx.close();
// Second device, same address: refused, and told why.
const two = await visit();
assert.deepEqual(two.codes, [429]);
await two.p.getByText(/Today's free credits for your network address were already taken\. Phone networks, offices and VPNs often share one address\./).waitFor();
assert.equal(await two.p.getByText('You are out of credits.').count(), 0);
assert.ok(await two.p.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-refused-'))));
if (shots && browserName === 'chromium') await two.p.screenshot({ path: `${shots}/sharedip-notice.png`, caret: 'initial' });
await two.p.reload();
await two.p.getByText(/network address were already taken/).waitFor();
await two.p.waitForTimeout(1500);
assert.deepEqual(two.codes, [429], 'a reload does not ask again the same day');
// The Credits screen still lets the user ask (NIGHT-1h: "Ask again", the refusal already shown); the answer names shared addresses and the local reset time.
await two.p.getByRole('button', { name: 'Get free or test credits' }).click();
// APP-look: the sentence about shared addresses is on the page of the line under the free-credits button ("New ones at …")
const cr = two.p.getByRole('dialog', { name: 'Credits' });
await cr.locator('.cr-sub').click();
await two.p.getByText(/free credits per day per network address/).waitFor();
await two.p.getByRole('dialog').getByRole('button', { name: 'Back', exact: true }).click();
// APP-look: "Ask again" is the free-credits button itself (shown as "Taken today", named "Taken today. Ask again")
await cr.getByRole('button', { name: /Ask again$/ }).click();
await two.p.getByText(/Today's free credits are used up\. They are counted per network address, and phone networks, offices and VPNs often share one/).waitFor();
assert.deepEqual(two.codes, [429, 429]);
assert.deepEqual([...one.errors, ...two.errors], []);
console.log('ok', browserName);
await two.ctx.close();
await b.close();
