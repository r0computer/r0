// U-tworow: a question stopped before its first word, or failed, then another one: the strict demo model still answers.
// Usage: node tests/browser/afterfail.mjs <app url>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
p.setDefaultTimeout(15000);
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(process.argv[2] ?? 'http://127.0.0.1:14175/');
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free')));
const box = p.locator('.composer textarea');
// the first message does not get through: the relay cannot be reached
let cut = true;
await p.route('**/api/relay', (r) => (cut ? r.abort() : r.continue()));
await box.fill('First question'); await p.locator('.send').click();
await p.locator('.msg.assistant').filter({ hasText: /could not be reached|connection/i }).first().waitFor();
cut = false;
await box.fill('Second question about zebras'); await p.locator('.send').click();
await p.locator('.msg.assistant .receipt-act').first().waitFor(); // APP-look: the answer's Receipt (the failed one has none)
const text = await p.locator('.msgs').innerText();
assert.doesNotMatch(text, /roles must alternate/);
assert.equal(await p.locator('.user-text').count(), 2);
assert.deepEqual(errors, []);
console.log('ok', browserName);
await b.close();
