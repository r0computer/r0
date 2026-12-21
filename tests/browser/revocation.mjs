// Item 34: kept evidence is re-checked on demand from the status page, and each answer's checks show the result.
// In demo mode the evidence is simulated, so the honest result is "not checked".
// usage: node tests/browser/revocation.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('textarea').fill('Short test for the re-check');
await p.locator('.send').click();
await p.locator('.meta button.link').first().waitFor({ timeout: 40000 });
await p.goto(url + '#/status');
await p.getByRole('heading', { name: 'Your earlier answers' }).waitFor({ timeout: 20000 });
await p.getByRole('button', { name: 'Re-check now' }).click();
await p.getByText(/Last re-check .*: \d+ still pass, \d+ no longer pass, \d+ not checked\./).waitFor({ timeout: 30000 });
const t = await p.locator('.pastchecks').innerText();
if (!/0 still pass, 0 no longer pass, 1 not checked/.test(t)) fail('unexpected summary: ' + t);
await p.locator('.pastchecks').scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/revocation-status.png` });
await p.goto(url + '#/');
await p.setViewportSize({ width: 1280, height: 900 });
await p.locator('button.hist', { hasText: 'Short test for the re-check' }).first().click();
await p.locator('.vtoggle').last().waitFor({ timeout: 20000 });
await p.locator('.vtoggle').last().click();
await p.getByText('Checked again later').waitFor({ timeout: 10000 });
const row = await p.locator('.vrows li', { hasText: 'Checked again later' }).innerText();
if (!/Not checked again: simulated enclave/.test(row)) fail('panel row: ' + row);
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, summary: t.match(/Last re-check[^\n]*/)[0] }));
await b.close();
