// Production, no model requests: the live enclave check passes in Chromium while the page contacts only its own
// origin (Intel collateral comes through r0 inside OHTTP), and the CLI does the same.
// Usage: node tests/browser/prod-collateral.mjs [appUrl]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const b = await chromium.launch();
const p = await (await b.newContext()).newPage();
const origins = new Set();
p.on('request', (q) => origins.add(new URL(q.url()).origin));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
const badge = p.locator('.badge').filter({ hasText: /Verified|Demo mode|failed|Could not/i });
await badge.waitFor({ timeout: 120000 });
await p.locator('.badge').filter({ hasText: /^Verified/ }).waitFor({ timeout: 120000 });
await p.locator('.badge').click();
await p.getByText(/Hardware quote is signed by Intel/).waitFor();
const intel = await p.locator('li, .check').filter({ hasText: /Hardware quote is signed by Intel/ }).first().innerText();
await b.close();
const others = [...origins].filter((o) => o !== new URL(url).origin);
assert.deepEqual(others, [], 'contacted: ' + others.join(', '));
console.log(JSON.stringify({ badge: 'Verified', intel: intel.replace(/\s+/g, ' ').slice(0, 120), origins: [...origins] }));
