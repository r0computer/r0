// SA-pqdown (T79): a configuration whose post-quantum relay key list is missing or holds only the X25519 key must not
// make the live app fall back to X25519: nothing may reach the relay, and the user sees why. Sends no chat message and
// nothing through the relay, so it is safe to run against production. Live mode only (demo mode keeps the fallback).
// On a local demo stack the configuration is also switched to live mode (the refusal comes before any enclave check).
// Usage: node tests/browser/pqdown.mjs <appUrl>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import { everyCheck } from './_acct.mjs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const b = await chromium.launch();
const out = {};
for (const mode of ['missing', 'damaged']) {
  const p = await (await b.newContext()).newPage();
  p.setDefaultTimeout(10000);
  let live = false; const relay = [];
  p.on('request', (q) => { if (q.method() === 'POST' && new URL(q.url()).pathname.endsWith('/relay')) relay.push(q.url()); });
  await p.route(/\/api\/config(\?|$)/, async (r) => {
    const res = await r.fetch(); const c = await res.json();
    if (c.mode === 'demo' && /127\.0\.0\.1|localhost/.test(url)) c.mode = 'live';
    live = c.mode === 'live';
    if (mode === 'missing') delete c.gatewayKeyConfigs; else c.gatewayKeyConfigs = 'zz' + c.gatewayKeyConfigs;
    await r.fulfill({ response: res, json: c });
  });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  // APP-look: a live configuration shows the line (big on the empty chat, small in the bar), its spoken label is the state
  const badge = p.getByRole('button', { name: /^Verification details for .*: .*(blocked|Verified|Partly|Not checked)/i }).first();
  await badge.waitFor({ timeout: 30000 });
  if (!live) { console.log('skip: not a live configuration'); await b.close(); process.exit(0); }
  await p.waitForTimeout(2000);
  assert.equal(relay.length, 0, `${mode}: ${relay.length} relay requests were sent with a downgraded key list`);
  assert.equal(await p.getByText('Not checked: r0 could not be reached').count(), 0, `${mode}: shown as a lost connection`);
  await p.getByRole('button', { name: /^Verification details for .*blocked/i }).first().click();
  await everyCheck(p); // APP-look: the reason stands in the check sheet's "Every check, one by one"
  await p.getByText(/post-quantum relay key/).first().waitFor();
  out[mode] = { relayRequests: relay.length, blocked: true, reasonShown: true };
  await p.context().close();
}
console.log(JSON.stringify(out));
await b.close();
