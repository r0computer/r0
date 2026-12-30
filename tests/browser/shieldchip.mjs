// S1-look (4): the "Shielded" chip next to "Verified" shows only the Shielded section; with a hardware chip as well, nothing.
// Needs a stack with R0_DEMO_MANY=1 R0_DEMO_SHIELDED=1 (chips appear from 7 models). usage: node tests/browser/shieldchip.mjs <app url>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.model-btn').click();
const chips = await p.locator('.picker-filters button').allInnerTexts();
const before = [await p.locator('.picker-opt:not(.sh-opt)').count(), await p.locator('.sh-opt').count()];
await p.locator('.picker-filters button', { hasText: /^Shielded$/ }).click();
const after = [await p.locator('.picker-opt:not(.sh-opt)').count(), await p.locator('.sh-opt').count()];
await p.locator('.picker-filters button', { hasText: /^Verified$/ }).click();
const both = [await p.locator('.picker-opt:not(.sh-opt)').count(), await p.locator('.sh-opt').count()];
assert.ok(chips.indexOf('Shielded') === chips.indexOf('Verified') + 1, 'Shielded chip right after Verified');
assert.ok(before[0] > 0 && before[1] > 0); assert.equal(after[0], 0); assert.ok(after[1] > 0); assert.deepEqual(both, [0, 0]);
console.log('shieldchip: ok'); await b.close();
