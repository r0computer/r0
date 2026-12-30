// E2E (demo stack): credit meter and local usage history. Free credits, single and compare answers are logged
// with their models; numbers add up with the balance; the low-balance notice appears; clearing history keeps credits;
// the history is never in plain storage. Usage: node tests/browser/usage.mjs <appUrl> <outDir>
import { tool } from './_look.mjs';
// APP-look: Compare is behind the plus (Tools > Compare models, a sub page): the first model offered turns it on, and the
// box then shows a "Compare: <model>" chip
async function compareOn(p) {
  await tool(p, 'Compare models');
  await p.locator('.tools [role=menuitemradio]').filter({ hasNotText: /^Off/ }).first().click();
  const t = p.locator('.tools'); for (let i = 0; i < 3 && (await t.count()); i++) { await t.locator('button').first().focus().catch(() => {}); await p.keyboard.press('Escape'); await p.waitForTimeout(100); }
  await p.locator('.tool-chip').filter({ hasText: /^Compare/ }).waitFor();
}
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem, waitCredits } from './_acct.mjs';
// APP-look: the meter and history are on Credits > Activity. (Local: the menu item is "Credits <n>", which
// _acct.mjs creditsPage's exact 'Credits' does not match.)
async function creditsPage(p, row) {
  await acctItem(p, /^Credits/);
  const d = p.getByRole('dialog', { name: 'Credits' }); await d.waitFor();
  await d.locator('.srow').filter({ hasText: new RegExp('^\\s*' + row) }).first().click();
  await p.getByRole('dialog', { name: row }).locator('.spage').waitFor();
}
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-usage';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [];
const r = {};
async function open(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('dialog', (d) => d.accept());
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await waitCredits(p, { min: 1 }, 30000);
  return p;
}
// waits until the message is really sent: right after Compare is turned on it is held (text still in the box) until the second model is checked
const ask = async (p, t) => { const n = await p.locator('.user-text').count(); await p.locator('textarea').fill(t); await p.keyboard.press('Control+Enter'); await p.locator('.user-text').nth(n).waitFor({ timeout: 60000 }); await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 }); await p.locator('.msg.assistant').last().getByRole('button', { name: /^Copy answer/ }).first().waitFor({ timeout: 30000 }); };
const stat = async (p, l) => Number(await p.locator('.stat', { hasText: l }).locator('.stat-v').innerText());

const p = await open({ width: 1280, height: 820 }, false);
await ask(p, 'one'); await ask(p, 'two');                     // 2 x 1 credit
await compareOn(p);
await ask(p, 'three');                                         // 1 + 2 credits
assert.equal(await p.locator('.chip.notice.low').count(), 0);
await ask(p, 'four'); await ask(p, 'five'); await ask(p, 'six'); // 20 - 2 - 12 = 6 left, below 3 x 3
await p.locator('.chip.notice.low').waitFor();
assert.match(await p.locator('.chip.notice.low').innerText(), /^6 credits left/);
r.low = 'shown at 6';
await waitCredits(p, { eq: 6 }); await creditsPage(p, 'Activity'); // APP-look: the meter and history are on Credits > Activity
await p.getByRole('dialog', { name: 'Activity' }).waitFor();
assert.equal(await stat(p, 'left'), 6);
assert.equal(await stat(p, 'used today'), 14);
assert.equal(await stat(p, 'last 7 days'), 14);
const models = await p.locator('.umodels li').allInnerTexts();
assert.deepEqual(models.map((x) => x.replace(/\s+/g, ' ')), ['Demo model 2 (simulated) 4 answers · 8 credits', 'Demo model (simulated) 6 answers · 6 credits']); // most credits first
await p.locator('.ucol').last().hover();
assert.match(await p.locator('.utip').innerText(), /14 credits/);
await p.screenshot({ path: `${out}/40-credits-usage-desktop.png` });
await p.getByRole('button', { name: 'Show as table' }).click();
assert.match(await p.locator('.utable tbody tr').last().innerText(), /14$/);
await p.locator('.uhist summary').click();
const hist = await p.locator('.uhist li').allInnerTexts();
assert.equal(hist.length, 11); // 10 answers + free credits
assert.match(hist.at(-1).replace(/\s+/g, ' '), /Free credits \+20/);
await p.screenshot({ path: `${out}/41-credits-history-desktop.png` });
r.meter = { models, entries: hist.length };
// not in plain storage
const plain = await p.evaluate(() => JSON.stringify({ ...localStorage }));
assert.ok(!/"kind":"(spend|free|refund)"/.test(plain), "usage in plain storage"); // (model names appear in the cached public config)
// clear history keeps credits
await p.getByRole('button', { name: 'Clear history' }).click();
await p.getByText('No usage yet.').waitFor();
assert.equal(await stat(p, 'left'), 6);
r.clear = 'ok';
await p.keyboard.press('Escape');

const m = await open({ width: 360, height: 640 }, true);
await ask(m, 'hello');
await m.getByLabel('Menu', { exact: true }).click();
await waitCredits(m, { eq: 19 }); await creditsPage(m, 'Activity'); // APP-look: Credits > Activity
await m.locator('.uchart').waitFor();
assert.equal(await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'mobile overflow');
await m.screenshot({ path: `${out}/42-credits-usage-mobile.png` });
r.mobile = 'ok';
console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
