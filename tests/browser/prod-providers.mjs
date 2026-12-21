// Production check (no model requests): the How page lists the providers and the second provider's router
// attestation verifies live in the browser through the r0 relay. Usage: node tests/browser/prod-providers.mjs [url] [shot]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const chat = [];
p.on('request', (r) => { if (r.method() === 'POST' && /\/relay$/.test(r.url())) chat.push(r.url()); });
await p.goto(url + '#/how');
await p.getByRole('heading', { name: 'Providers' }).waitFor({ timeout: 30000 });
const tin = p.locator('.pcard').filter({ hasText: 'Tinfoil' });
assert.match(await tin.innerText(), /Answering · \d+ models?|Attestation checkable now; answers soon/);
assert.match(await p.locator('.pcard').filter({ hasText: 'NEAR AI' }).innerText(), /Answering · \d+ models?/);
await tin.getByRole('button', { name: /Check attestation now/ }).click();
await tin.locator('.hw').waitFor({ timeout: 90000 });
const t = await tin.innerText();
assert.match(t, /(Verified|Partly verified)[\s\S]*AMD platform fixes for known SEV-SNP attacks|Verified/, t);
await p.screenshot({ path: process.argv[3] ?? '/tmp/prod-providers.png', fullPage: true });
assert.deepEqual(errors, []);
console.log(JSON.stringify({ summary: t.match(/(Partly verified|Verified): .*/)?.[0], relayRequests: chat.length }));
await b.close();
