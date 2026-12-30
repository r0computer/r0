// U-find (demo stack started with R0_DEMO_MANY=1): the long model list has a search field and filter chips. Typing in
// the list searches, chips add up, Enter picks, Escape clears then closes, nothing typed leaves the device.
// usage: node tests/browser/modelfind.mjs <app url> <out dir>   (R0_BROWSER / R0_DEVICE as usual)
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-find';
fs.mkdirSync(out, { recursive: true });
const phone = process.env.R0_DEVICE === 'iphone', tag = `${browserName}-${phone ? 'phone' : 'desktop'}`;
const b = await chromium.launch();
const ctx = await b.newContext({ ...(phone ? {} : { viewport: { width: 1280, height: 800 } }), extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
const press = (l) => (phone ? l.tap() : l.click());
const names = () => p.locator('.opt-name').allInnerTexts();
const find = p.getByRole('searchbox', { name: 'Find a model' });
// APP-look: the field sits behind the Search button of the list's header; typing in the list opens it, Escape clears
// and closes it
const findVal = async () => ((await find.count()) ? find.inputValue() : '');
const openFind = async () => { if (!(await find.count())) await press(p.locator('.picker-head').getByRole('button', { name: 'Search' })); await find.waitFor(); await press(find); };
const chip = (n) => p.locator('.picker-filters').getByRole('button', { name: n });
const open = async () => { await press(p.locator('.model-btn')); await p.locator('.picker-list').waitFor(); };

await open();
await p.waitForFunction(() => document.querySelectorAll('.picker-opt').length === 8, null, { timeout: 60000 });
assert.ok(await p.evaluate(() => document.activeElement.classList.contains('picker-list')), 'opening does not raise the phone keyboard');
await p.waitForTimeout(300);
await p.screenshot({ path: `${out}/${tag}-all.png`, caret: 'initial' });
// layout: everything inside the screen; the list keeps most of the sheet
const g = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); const a = r('.picker-pop'), l = r('.picker-list'); return { left: a.left, right: a.right, bottom: a.bottom, share: l.height / a.height, vw: innerWidth, vh: innerHeight }; });
assert.ok(g.left >= -0.5 && g.right <= g.vw + 0.5 && g.bottom <= g.vh + 0.5, 'inside the screen ' + JSON.stringify(g));
assert.ok(g.share > 0.6, 'list share ' + g.share);

const during = []; p.on('request', (r) => during.push(r.method() + ' ' + new URL(r.url()).pathname + ' ' + (r.postData() ?? '').length));
await p.keyboard.type('beta3');
assert.equal(await find.inputValue(), 'beta3');
assert.deepEqual((await names()).map((n) => n.split(' (')[0]), ['Beta 3B', 'Beta 30B']);
await p.keyboard.press('Escape'); // clears
assert.equal(await findVal(), ''); assert.equal((await names()).length, 8);
await press(chip('Reads images'));
assert.equal(await p.locator('.picker-pop').count(), 1, 'a chip does not close the list');
assert.equal((await names()).length, 4);
await press(chip('Small and cheap'));
assert.deepEqual((await names()).map((n) => n.split(' (')[0]), ['Demo model 2', 'Beta 3B']);
assert.equal(await chip('Small and cheap').getAttribute('aria-pressed'), 'true');
await p.screenshot({ path: `${out}/${tag}-filtered.png`, caret: 'initial' });
await openFind(); await p.keyboard.type('zzz');
await p.getByText('No listed model matches.').waitFor();
await press(p.getByRole('button', { name: 'Show all' }));
assert.equal((await names()).length, 8);
await openFind(); await p.keyboard.type('gamma 90');
await p.keyboard.press('Enter');
await p.locator('.picker-pop').waitFor({ state: 'detached' });
assert.match(await p.locator('.model-btn .model-name').innerText(), /^Gamma 90B/);
// reopened: no old search, the current model is highlighted; Escape closes
await open();
assert.equal(await findVal(), ''); assert.equal((await names()).length, 8);
assert.match(await p.locator('.picker-opt.hi .opt-name').innerText(), /^Gamma 90B/);
await p.keyboard.press('Escape');
assert.equal(await p.locator('.picker-pop').count(), 0);
await open(); await p.locator('.picker-foot summary').click();
await p.getByText('Closed models served through proxies are never offered.').waitFor();
await press(p.getByRole('button', { name: 'Close model list' }));
assert.equal(await p.locator('.picker-pop').count(), 0);
console.log(JSON.stringify({ ok: tag, share: +g.share.toFixed(2), requestsWhileSearching: during, errors }));
await b.close();
if (errors.length) process.exit(1);
