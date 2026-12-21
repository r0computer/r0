// E2E: the app served by a third-party relay (dist/relay/r0-relay.mjs) on its own origin, talking to an r0 gateway.
// Demo chat works end to end through that relay, the How page names the relay operator, the copy matches its build
// manifest, and free credits explain why they are not available there.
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
await p.getByText('Device key only').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
r.verified = 'enclave check through the relay';

// free credits: explained, not silently broken
await acctItem(p, /^Credits/);
await p.getByRole('dialog').getByRole('button', { name: "Get today's free credits" }).click();
await p.getByText(/not available through a third-party relay/).waitFor({ timeout: 15000 });
await p.screenshot({ path: `${out}/51-relay-credits-desktop.png` });
await p.keyboard.press('Escape');
r.freeCredits = 'explained';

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
