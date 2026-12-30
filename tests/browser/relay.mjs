// E2E: the app served by a third-party relay (dist/relay/r0-relay.mjs) on its own origin, talking to an r0 gateway.
// Demo chat works end to end through that relay, the How page names the relay operator, the copy matches its build
// manifest, and free credits and the free Shielded trial explain why they are not available there.
// Usage: node tests/browser/relay.mjs <relayOrigin> <outDir>   (relay started with R0_APP_DIR=packages/app/dist)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.2:18080/';
const out = process.argv[3] ?? '/tmp/r0-relay';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const r = {};
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error' && !/403/.test(m.text())) errors.push(m.text()); });
const origins = new Set();
p.on('request', (q) => origins.add(new URL(q.url()).origin));

await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
r.verified = 'enclave check through the relay';

// free credits: explained, not silently broken
await acctItem(p, /^Credits/);
await p.getByRole('dialog').getByRole('button', { name: "Get today's free credits" }).click();
await p.getByText(/not available through a third-party relay/).waitFor({ timeout: 15000 });
await p.screenshot({ path: `${out}/51-relay-credits-desktop.png` });
await p.keyboard.press('Escape');
r.freeCredits = 'explained';

// NIGHT-4d: the free Shielded trial cannot come through a third-party relay (r0 counts it per IP address). Sending a
// trial message says so in words, before anything leaves the device (it said "used up", after a bare 404).
await p.locator('.model-btn').click();
const trialRow = p.locator('.sh-opt').filter({ has: p.locator('.sh-trial', { hasText: 'Free trial' }) }).first();
if (await trialRow.count()) {
  await trialRow.click();
  await p.locator('.sh-badge').waitFor();
  await p.locator('textarea').fill('Hello there');
  await p.locator('.send').click();
  const pv = p.locator('#shield-preview');
  await Promise.race([pv.waitFor().then(() => pv.getByRole('button', { name: /^(Accept and send|Send as shown)$/ }).click()), p.getByText(/not available through a third-party relay/).first().waitFor()]);
  const refusal = p.getByText(/free Shielded trial is given out by r0 per IP address.*Nothing was sent\./).first();
  await refusal.waitFor({ timeout: 15000 });
  assert.doesNotMatch(await refusal.innerText(), /used up/);
  assert.equal(await p.locator('.msg.assistant').last().locator('.sh-note').count(), 0, 'a refused message has no "swapped before sending" footer');
  await p.screenshot({ path: `${out}/53-relay-trial.png` });
  r.shieldedTrial = 'explained, nothing sent';
} else { await p.keyboard.press('Escape'); r.shieldedTrial = 'no trial listed'; }

// How page names the relay operator
await p.goto(url + '#/how');
const how = await p.locator('ol.how').innerText();
assert.match(how, new RegExp(`served by ${new URL(url).host.replace(/\./g, '\\.')}, which also runs the relay; r0 runs only the gateway`));
await p.screenshot({ path: `${out}/52-relay-how-desktop.png`, fullPage: true });
r.how = 'names the relay operator';

// this copy matches its manifest
await p.goto(url + '#/integrity');
await p.getByRole('heading', { name: 'This app matches its build manifest' }).waitFor({ timeout: 30000 });
r.integrity = 'matches';

// Only the relay origin, plus the public Intel collateral service in live mode (allowed by the CSP, documented).
const others = [...origins].filter((o) => o !== new URL(url).origin);
assert.deepEqual(others, [], 'the page talks only to the relay origin');
assert.deepEqual(errors, []);
console.log(JSON.stringify(r, null, 1));
await b.close();
