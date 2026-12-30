// Prod check, sends no message: a Word document is read in the live app under its real CSP, and its text leaves in no request.
// Usage: [R0_BROWSER=webkit R0_DEVICE=iphone] node tests/browser/prod-docx.mjs [https://app.r0.computer/]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const b = await chromium.launch();
const p = await b.newPage();
p.setDefaultTimeout(20000);
const errors = [], sent = [];
let freeUsed = false;
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('response', (r) => { if (r.status() === 429 && r.url().endsWith('/api/credits/free')) freeUsed = true; else if (r.status() >= 400) console.log('http', r.status(), r.request().method(), r.url()); });
p.on('request', (r) => sent.push(r.url() + (r.postDataBuffer()?.toString('latin1') ?? '')));
await p.goto(process.argv[2] ?? 'https://app.r0.computer/');
await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.composer textarea').waitFor();
await p.locator('input[type=file]').first().setInputFiles({ name: 'report.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: fs.readFileSync(new URL('../../packages/app/test/fixtures/report.docx', import.meta.url)) });
await p.locator('.chip', { hasText: 'report.docx' }).waitFor();
assert.match(await p.locator('.composer').innerText(), /marked as hidden in Word/);
assert.ok(!sent.some((x) => x.includes('Revenue rose')));
// each new profile asks for the day's free credits; when this address has used them up, that 429 is expected
assert.deepEqual(errors.filter((e) => !(freeUsed && /status of 429/.test(e))), []);
console.log('ok', browserName, 'requests', sent.length);
await b.close();
