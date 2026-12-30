// NIGHT-1h: a new user on a phone whose network address already had today's free credits (shared phone/office/VPN
// address). Before: a message said "Get free daily credits or buy more in Credits" (that only gets refused again);
// in Credits, the answer to "Get today's free credits" was printed under the packs, off-screen on a phone, so the tap
// seemed to do nothing; and a pack tapped without any payment wallet prepared credits for about 2 s before saying a
// wallet is needed. Now: the message names what works today, the Free section says the credits were taken (button
// "Ask again", answer right under it), and a pack without a wallet says so at once.
// usage: node tests/browser/freetaken.mjs <app url> [out dir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://127.0.0.1:14175/', out = '/tmp/r0t-freetaken'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); p.setDefaultTimeout(15000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const BODY = { error: "Today's free credits are used up. Phone networks, offices and VPNs often share one network address, so another device may have taken them. They reset at 00:00 UTC. You can also use a code or buy credits.", remaining: 0 };
let refuse = true, buys = 0;
await p.route('**/credits/free', (r) => refuse ? r.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify(BODY) }) : r.continue());
p.on('request', (r) => { if (/\/credits\/buy|\/buy\//.test(r.url())) buys++; });
const shot = (n) => browserName === 'chromium' ? p.screenshot({ path: `${out}/${n}.png`, caret: 'initial' }) : undefined;
const inView = async (loc) => { const bb = await loc.boundingBox(); return !!bb && bb.y >= 0 && bb.y + bb.height <= 844; };

await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
await p.locator('.chip.notice', { hasText: 'were already taken' }).waitFor({ timeout: 60000 });

// 1. A message says what works today, not "get free daily credits".
await p.getByLabel('Message', { exact: true }).fill('hello'); await p.locator('.send').click();
const err = p.locator('.msg .error, [class*=error]').filter({ hasText: 'were already taken' }).first();
await err.waitFor({ timeout: 30000 });
const et = await err.innerText();
assert.match(et, /00:00 UTC/); assert.match(et, /use a code or buy test credits/); assert.match(et, /Nothing was sent/);
assert.equal(await p.getByText('Get free daily credits', { exact: false }).count(), 0, 'still points to the free credits');
await shot('1-message');

// 2. Credits: the Free section knows; "Ask again" answers right under the button, on screen.
await p.getByText('Get free or test credits').click();
const dlg = p.locator('[role=dialog]').last();
await dlg.getByText("Today's free credits for your network address were already taken. A code or test credits below work today.").waitFor();
assert.equal(await dlg.getByRole('button', { name: /Get today['\u2019]s free credits/ }).count(), 0);
const again = dlg.getByRole('button', { name: 'Ask again' });
await again.click();
const freeMsg = again.locator('xpath=following-sibling::p[@role="status"][1]');
await freeMsg.filter({ hasText: 'used up' }).waitFor();
assert.ok(await inView(freeMsg), 'the answer to Ask again is off-screen');
await shot('2-ask-again');

// 3. A pack without any payment wallet: told at once, nothing prepared, nothing asked of r0.
// APP-look: the packs stand behind the pack tiles of Credits; a tile opens its page with the pack button
await dlg.locator('.cr-tile').first().click();
const pack = dlg.locator('.packs button').first();
await pack.scrollIntoViewIfNeeded();
const t0 = Date.now(); await pack.click();
const buyMsg = dlg.locator('.packs + p[role=status]');
await buyMsg.filter({ hasText: 'Create a payment wallet in Account' }).waitFor({ timeout: 3000 });
assert.ok(Date.now() - t0 < 1000, `wallet message took ${Date.now() - t0} ms`);
assert.doesNotMatch(await buyMsg.innerText(), /Preparing/);
assert.match(await buyMsg.innerText(), /Nothing was paid/);
assert.equal(buys, 0, 'a purchase request went out');
await shot('3-no-wallet');

// 4. The address gets credits again (new day, other network): Ask again adds them and the note goes. Local stacks only:
// on production this would take real free credits from the public tier.
const local = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url);
if (local) {
refuse = false;
await dlg.getByRole('button', { name: 'Back', exact: true }).click(); // APP-look: back from the pack page to Credits
await again.scrollIntoViewIfNeeded(); await again.click();
const added = dlg.locator('.cr-free').locator('xpath=following-sibling::p[@role="status"][1]');
await added.filter({ hasText: /Added \d+ free credits/ }).waitFor();
assert.ok(await inView(added));
assert.equal(await dlg.getByText('A code or test credits below work today.').count(), 0);
// APP-look: after a claim the free button shows today's claim ("Taken today", from the usage list), not the free
// button again; the refused state is gone (the callout above), the answer says what was added
assert.equal((await dlg.locator('.cr-free').innerText()).trim(), 'Taken today');
}
assert.deepEqual(errors, []);
console.log('ok freetaken', browserName, local ? '' : '(steps 1-3; no real claim on production)');
await b.close();
