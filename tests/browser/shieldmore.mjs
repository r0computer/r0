// E2E (demo stack with R0_DEMO_SHIELDED=1 R0_DEMO_MANY=1): S1-more. A long Shielded list stays easy (APP-look: on the
// list's Shielded half, the Verified half holds no Shielded model): the 8 recommended Shielded models and "Show all 12", grouped by maker; search and the Coding and Reasoning chips
// narrow both sections; a hardware chip (Post-quantum) hides every Shielded model. Phone and desktop.
// Usage: node tests/browser/shieldmore.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pickerHalf } from './_look.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-shieldmore';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
for (const [w, h, touch] of [[1280, 860, false], [390, 844, true]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.locator('.model-btn').click();
  const sh = p.locator('.sh-opt');
  // APP-look: the list opens on the Verified half (no Shielded rows there); the Shielded half holds them
  await p.locator('.picker-opt').first().waitFor();
  assert.equal(await sh.count(), 0, 'no Shielded row on the Verified half');
  await pickerHalf(p, 'Shielded');
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 8).catch(async (e) => { throw new Error(`expected 8 recommended, saw ${await sh.count()}`); });
  assert.equal(await p.locator('.picker-opt:not(.sh-opt)').count(), 0, 'no Verified row on the Shielded half');
  await p.screenshot({ path: `${out}/recommended-${w}.png` });
  const t0 = Date.now();
  await p.getByRole('button', { name: 'Show all 12 Shielded models' }).click();
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 11).catch(async (e) => { throw new Error(`expected 11 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  const showMs = Date.now() - t0;
  // S1-all: older generations wait under "Older models", closed by default
  assert.equal(await sh.filter({ hasText: 'Shielded sim 10' }).count(), 0, 'older model hidden until opened');
  const olderBtn = p.getByRole('button', { name: 'Older models (1)' });
  assert.equal(await olderBtn.getAttribute('aria-expanded'), 'false');
  await olderBtn.click();
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 12).catch(async (e) => { throw new Error(`expected 12 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  assert.equal(await p.getByRole('button', { name: 'Hide older models' }).getAttribute('aria-expanded'), 'true');
  const lastTwo = await p.locator('#mp-list > li').evaluateAll((ls) => ls.slice(-4).map((l) => l.textContent.trim().slice(0, 30)));
  assert.ok(lastTwo.some((t) => t.startsWith('Hide older models')) && lastTwo.some((t) => t.startsWith('Shielded sim 10')), `older section last: ${lastTwo}`);
  // grouped by maker, each maker once per section (S1-ux: without an invite, invite-only models come last under their own heading)
  const heads = await p.locator('.sh-maker, .sh-inv, .sh-older').evaluateAll((ls) => ls.map((l) => l.classList.contains('sh-inv') || l.classList.contains('sh-older') ? '|' : l.textContent.toLowerCase()));
  for (const part of heads.join(',').split('|')) { const hs = part.split(',').filter(Boolean); assert.equal(new Set(hs).size, hs.length, `a maker twice in one section: ${heads}`); }
  assert.deepEqual([...new Set(heads.filter((h) => h !== '|'))], ['demo', 'demo b'], `makers: ${heads}`);
  await p.screenshot({ path: `${out}/all-${w}.png`, fullPage: false });
  await p.getByRole('button', { name: 'Hide older models' }).click();
  await p.getByRole('button', { name: 'Older models (1)' }).waitFor();
  // search covers every Shielded model (APP-look: the field sits behind the Search button of the list's header)
  if (!(await p.getByRole('searchbox', { name: 'Find a model' }).count())) await p.locator('.picker-head').getByRole('button', { name: 'Search' }).click();
  await p.getByRole('searchbox', { name: 'Find a model' }).fill('coder');
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 1).catch(async (e) => { throw new Error(`expected 1 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  assert.match(await sh.first().innerText(), /Shielded sim 11 Coder/);
  // a search looks through the older ones too, without opening them
  await p.getByRole('searchbox', { name: 'Find a model' }).fill('sim 10');
  await p.waitForFunction(() => [...document.querySelectorAll('.sh-opt')].some((l) => l.textContent.includes('Shielded sim 10')));
  await p.getByRole('searchbox', { name: 'Find a model' }).fill('');
  // chips
  const chip = (name) => p.locator('.picker-filters').getByRole('button', { name, exact: true });
  await chip('Coding').click();
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 1).catch(async (e) => { throw new Error(`expected 1 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  await chip('Coding').click();
  await chip('Reasoning').click();
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 4).catch(async (e) => { throw new Error(`expected 4 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  await chip('Reasoning').click();
  // APP-look: hardware chips (Post-quantum) are not offered on the Shielded half: no Shielded model runs in hardware
  assert.equal(await chip('Post-quantum').count(), 0, 'no hardware chip on the Shielded half');
  for (let k = 0; k < 3 && await p.locator('.picker-pop').count(); k++) await p.keyboard.press('Escape');
  await p.locator('.picker-pop').waitFor({ state: 'detached' });
  // opened again: back to the recommended view
  await p.locator('.model-btn').click();
  await pickerHalf(p, 'Shielded');
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 8).catch(async (e) => { throw new Error(`expected 8 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(over <= 0, `wider than the screen by ${over}px`);
  console.log(`ok ${w}: 8 recommended, all 12 by maker in ${showMs} ms (1 under Older models), search and chips`);
  await ctx.close();
}
await b.close();
assert.deepEqual(errors, []);
console.log('shieldmore: ok');
