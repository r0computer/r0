// U-unreached (demo stack started with R0_DEMO_MANY=1): the relay refuses everything while the model list is checked.
// The models stay listed as "Not checked yet", nothing claims a failed attestation, and once the relay answers again
// they are checked without the user doing anything. usage: node tests/browser/busy.mjs <app url>   (about 50 s)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
await p.waitForTimeout(1500); // start-up work done
let refused = 0;
await p.route('**/api/relay', (r) => { refused++; return r.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"slow down"}' }); });
await p.locator('.model-btn').click();
// APP-look: the status word of a row is the dot's spoken text in .hw-btn
const chip = (t) => p.locator('.picker-opt .hw-btn', { hasText: t }).count();
await p.waitForFunction(() => [...document.querySelectorAll('.picker-opt .hw-btn')].filter((e) => e.textContent.includes('Not checked yet')).length === 7, null, { timeout: 45000 });
assert.equal(await p.locator('.picker-opt').count(), 8, 'every model stays listed');
await p.locator('.picker-foot summary').click();
const foot = await p.locator('.picker-foot p').innerText();
assert.match(foot, /could not run just now/); assert.doesNotMatch(foot, /did not verify/);
await p.unroute('**/api/relay');
await p.waitForFunction(() => ![...document.querySelectorAll('.picker-opt .hw-btn')].some((e) => /Not checked yet|Checking/.test(e.textContent)), null, { timeout: 50000 });
assert.equal(await chip('Demo: not in hardware'), 8);
console.log(JSON.stringify({ ok: true, refused, errors }));
await b.close();
if (errors.length) process.exit(1);
