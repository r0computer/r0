// Production check (no model requests): the status page lists every live model and the attest-only provider,
// and the browser's own check of one model verifies. Usage: node tests/browser/prod-status.mjs [url] [shot]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await p.goto(url + '#/status');
await p.locator('.scard').first().waitFor({ timeout: 30000 });
const cards = p.locator('.scard');
const n = await cards.count();
assert.ok(n >= 4, 'models + provider');
// P1d: AMD models are verified with warnings. A card the page marks 'No longer offered' (a model r0 dropped from the list,
// e.g. its provider answered 503 for an hour) may show any state: users are not offered it.
for (let i = 0; i < n; i++) if (!/No longer offered/.test(await cards.nth(i).innerText())) assert.match(await cards.nth(i).locator('.spill').innerText(), /^(Verified|Partly verified)/);
const first = cards.first();
await first.getByRole('button', { name: 'Check now on this device' }).click();
await first.locator('.hw').waitFor({ timeout: 120000 });
// Checks run from one address share the relay's per-address limit: a refused check says so and is not a failure. Once more after a minute.
if (/Not checked yet/.test(await first.locator('.hw').innerText()) && /Too many requests/.test(await first.innerText())) {
  await p.waitForTimeout(65000);
  await first.getByRole('button', { name: 'Check again on this device' }).click();
  await first.locator('.hw').filter({ hasNotText: 'Not checked yet' }).waitFor({ timeout: 120000 });
}
assert.match(await first.locator('.hw').innerText(), /^Verified/);
await p.screenshot({ path: process.argv[3] ?? '/tmp/prod-status.png', fullPage: true });
assert.deepEqual(errors, []);
console.log(JSON.stringify({ cards: n, ownCheck: await first.locator('.hw').innerText() }));
await b.close();
