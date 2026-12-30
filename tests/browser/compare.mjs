// E2E (demo stack): compare mode. One question to two verified models side by side; each answer has its own
// checks and a valid receipt; credits are taken for both; "Continue with this" swaps which answer follow-ups use;
// the pair survives a reload. Usage: node tests/browser/compare.mjs <appUrl> <outDir>
import { tool } from './_look.mjs';
import { chromium } from './_browser.mjs';
import { receiptDetails } from './_acct.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { waitCredits } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-compare';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [];
const r = {};

async function open(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return p;
}
const credits = async (p) => Number((await p.locator('.acct-row').getAttribute('data-credits')).match(/\d+/)[0]);
const idle = (p) => p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
// APP-look: Compare is behind the plus (Tools > Compare models, a page of choices: Off, then "with <model>" for each
// verified model, or "On" while the others are still being checked); when on, the box shows a chip with a cross.
// Escape first leaves a page of the panel, then closes it
const closeTools = async (p) => { for (let i = 0; i < 3 && await p.locator('.tools').count(); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(150); } assert.equal(await p.locator('.tools').count(), 0, 'tools still open'); };
const cmpPage = async (p) => { await tool(p, 'Compare models'); return p.locator('.tools'); };
const cmpOn = async (p, which = /^with Demo model 2/) => { const t = await cmpPage(p); await t.getByRole('menuitemradio', { name: which }).click(); await closeTools(p); };
const cmpOff = (p) => p.getByRole('button', { name: 'Turn off Compare' }).click();

const p = await open({ width: 1280, height: 820 }, false);
await waitCredits(p, { min: 1 }, 30000); // free daily credits claimed
const c0 = await credits(p);
// offered once a second model is verified; the second model (demo/qwen-sim) is the one picked
await (await cmpPage(p)).getByRole('menuitemradio', { name: /^with Demo model 2 \(simulated\)/ }).waitFor({ timeout: 30000 });
await closeTools(p); await cmpOn(p);
assert.match(await p.locator('.tool-chips').innerText(), /^Compare: Demo model 2 \(simulated\)$/);
await p.screenshot({ path: `${out}/28-compare-composer-desktop.png` });
await p.locator('textarea').fill('Which is bigger, 2 or 3?');
await p.keyboard.press('Control+Enter');
await idle(p);
const cols = p.locator('.compare .cmp-col');
assert.equal(await cols.count(), 2);
assert.match(await cols.nth(0).locator('.cmp-head').innerText(), /Demo model \(simulated\)[\s\S]*follow-ups use this/);
assert.match(await cols.nth(1).locator('.cmp-head').innerText(), /Demo model 2 \(simulated\)/);
for (let k = 0; k < 2; k++) {
  await cols.nth(k).getByRole('button', { name: 'Receipt' }).waitFor({ timeout: 30000 });
  assert.ok((await cols.nth(k).locator('.md').innerText()).length > 20, 'empty answer in column ' + k);
}
await p.waitForTimeout(300);
assert.equal(await credits(p), c0 - 3, 'credits for both models (1 + 2)'); // demo models cost 1 and 2
await p.screenshot({ path: `${out}/29-compare-answers-desktop.png` });
r.answers = 'both, -3 credits';

// each column's receipt is valid and names its own model
const receipts = [];
for (let k = 0; k < 2; k++) {
  await cols.nth(k).getByRole('button', { name: 'Receipt' }).click();
  await receiptDetails(p); // APP-look: the downloads stand behind Details
  const dl = p.waitForEvent('download');
  await p.getByText('Download receipt with conversation').click();
  receipts.push(fs.readFileSync(await (await dl).path(), 'utf8'));
  // APP-look: at 1280 px the receipt is a column that stays open and follows the answer tapped; Escape on a phone
  if (await p.locator('.receipt-col').count()) await p.getByRole('button', { name: 'Close receipt' }).click(); else await p.keyboard.press('Escape');
}
assert.deepEqual(receipts.map((x) => JSON.parse(x).core.model), ['demo/llama-sim', 'demo/qwen-sim']);
const v = await (await b.newContext()).newPage();
for (const rc of receipts) {
  await v.goto(url + '#/verify');
  await v.locator('.page-rows').getByRole('button', { name: 'Paste it instead' }).click(); // APP-rest: the paste box is behind a row
  await v.locator('textarea.paste').fill(rc);
  await v.locator('textarea.paste').dispatchEvent('change');
  await v.getByText(/Receipt is valid|Receipt failed/).waitFor({ timeout: 30000 });
  assert.equal(await v.getByText('Receipt is valid').count(), 1, 'receipt not valid');
}
r.receipts = 'both valid';

// continue with the second answer
await cols.nth(1).getByRole('button', { name: /Continue with the answer from Demo model 2/ }).click();
assert.match(await cols.nth(0).locator('.cmp-head').innerText(), /Demo model 2 \(simulated\)[\s\S]*follow-ups use this/);
r.swap = 'ok';
// a follow-up without compare is a normal single answer
await cmpOff(p);
await p.locator('textarea').fill('And 4?');
await p.keyboard.press('Control+Enter');
await idle(p);
assert.equal(await p.locator('.msg.assistant').count(), 2);
assert.equal(await p.locator('.compare').count(), 1);
// reload: the pair is saved in the vault
await p.reload();
await p.locator('.history .hist').first().click();
await p.locator('.compare .cmp-col').nth(1).waitFor();
assert.match(await p.locator('.compare .cmp-col').nth(0).locator('.cmp-head').innerText(), /Demo model 2/);
r.reload = 'ok';
r.desktop = 'ok';

// mobile: columns stack, no overflow
const m = await open({ width: 360, height: 640 }, true);
// The second model is checked only once Compare is tapped. A message sent during that check waits for it; it used to go
// to the first model alone. The relay is slowed down here so that the check is always still running.
await waitCredits(m, { min: 1 }, 30000);
await m.route('**/relay', async (x) => { await new Promise((ok) => setTimeout(ok, 2500)); await x.continue().catch(() => {}); });
await cmpOn(m, /^(On|with Demo model 2)/);
await m.locator('textarea').fill('hello');
await m.keyboard.press('Control+Enter');
// APP-look: the waiting state is said on the Compare page behind the plus
await (await cmpPage(m)).getByText('checking the second model, then both answer').waitFor({ timeout: 2000 });
await closeTools(m);
assert.equal(await m.locator('textarea').inputValue(), 'hello');
assert.equal(await m.locator('.msg').count(), 0, 'nothing sent yet');
// turning Compare off cancels the wait: the text stays, nothing is sent
await cmpOff(m);
await m.waitForTimeout(300);
assert.equal(await m.locator('textarea').inputValue(), 'hello');
assert.equal(await m.locator('.msg').count(), 0, 'cancelled, nothing sent');
await cmpOn(m, /^(On|with Demo model 2)/);
await m.locator('textarea').press('Control+Enter');
await m.locator('.cmp-col').nth(1).waitFor({ timeout: 60000 });
await m.unroute('**/relay');
r.held = 'ok';
await m.locator('.send.stop').waitFor({ state: 'detached', timeout: 60000 });
await idle(m);
const [b0, b1] = [await m.locator('.cmp-col').nth(0).boundingBox(), await m.locator('.cmp-col').nth(1).boundingBox()];
assert.ok(b1.y > b0.y + b0.height - 1, 'columns should stack on mobile');
assert.equal(await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'mobile overflow');
await m.screenshot({ path: `${out}/30-compare-mobile.png`, fullPage: false });
r.mobile = 'ok';

console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
