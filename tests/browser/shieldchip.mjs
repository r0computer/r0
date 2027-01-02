// S1-look (4), APP-look screens2: the model list has two halves. "Shielded" shows only Shielded models and offers no
// hardware chip; "Verified" shows only models in verified hardware. (Was: a Shielded chip next to Verified.)
// Needs a stack with R0_DEMO_MANY=1 R0_DEMO_SHIELDED=1. usage: node tests/browser/shieldchip.mjs <app url>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import { pickerHalf } from './_look.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.model-btn').click();
const tabs = await p.locator('.mp-halves [role=tab]').allInnerTexts();
assert.deepEqual(tabs.map((t) => t.trim()), ['Verified', 'Shielded'], 'two halves: ' + tabs);
assert.equal(await p.locator('.mp-half.on').innerText(), 'Verified', 'opens on the half of the model in use');
const count = async () => [await p.locator('.picker-opt:not(.sh-opt)').count(), await p.locator('.sh-opt').count()];
const chips = async () => (await p.locator('.picker-filters button').allInnerTexts()).map((t) => t.trim());
const v = await count(); const vChips = await chips();
await pickerHalf(p, 'Shielded');
const s = await count(); const sChips = await chips();
assert.ok(v[0] > 0 && v[1] === 0, 'Verified half: only hardware models ' + v);
assert.ok(s[0] === 0 && s[1] > 0, 'Shielded half: only Shielded models ' + s);
assert.ok(!vChips.includes('Shielded') && !sChips.includes('Shielded'), 'no Shielded chip any more');
assert.ok(vChips.includes('Post-quantum') && !sChips.includes('Post-quantum'), `no hardware chip on the Shielded half: ${vChips} / ${sChips}`);
await pickerHalf(p, 'Verified');
assert.deepEqual(await count(), v, 'back to the Verified half');
console.log('shieldchip: ok'); await b.close();
