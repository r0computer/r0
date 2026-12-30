// Browser test of the REAL attestation path: verifies a live NEAR AI enclave in headless Chromium.
import { chromium } from './_browser.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 } });
const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge:not(.busy)').waitFor({ timeout: 90000 });
const badge = await p.locator('.badge').innerText();
await p.locator('.badge').click();
await p.getByText('Re-verify now').waitFor();
const sheet = await p.locator('.sheet-body').innerText();
await p.screenshot({ path: '/tmp/r0t/live-verify.png', fullPage: false });
console.log(JSON.stringify({ badge, sheet: sheet.slice(0, 2500), errors }, null, 1));
await b.close();
