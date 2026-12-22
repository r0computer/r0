// E2E (demo stack with R0_DEMO_SHIELDED=1 R0_DEMO_MANY=1): S1-more. A long Shielded list stays easy: Verified first,
// then the 8 recommended Shielded models and "Show all 12", grouped by maker; search and the Coding and Reasoning chips
// narrow both sections; a hardware chip (Post-quantum) hides every Shielded model. Phone and desktop.
// Usage: node tests/browser/shieldmore.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
  await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.locator('.model-btn').click();
  const sh = p.locator('.sh-opt');
  await p.locator('.sh-group', { hasText: 'Shielded, recommended' }).waitFor();
  assert.equal(await sh.count(), 8, 'eight recommended');
  // Verified rows come before the Shielded section
  const order = await p.locator('#mp-list > li').evaluateAll((ls) => ls.map((l) => l.classList.contains('sh-group') ? 'S' : l.classList.contains('picker-opt') && !l.classList.contains('sh-opt') ? 'V' : ''));
  assert.ok(order.indexOf('V') >= 0 && order.lastIndexOf('V') < order.indexOf('S'), 'Verified first');
  await p.screenshot({ path: `${out}/recommended-${w}.png` });
  const t0 = Date.now();
  await p.getByRole('button', { name: 'Show all 12 Shielded models' }).click();
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 12).catch(async (e) => { throw new Error(`expected 12 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  const showMs = Date.now() - t0;
  // grouped by maker, each maker once per section (S1-ux: without an invite, invite-only models come last under their own heading)
  const heads = await p.locator('.sh-maker, .sh-inv').evaluateAll((ls) => ls.map((l) => l.classList.contains('sh-inv') ? '|' : l.textContent.toLowerCase()));
  for (const part of heads.join(',').split('|')) { const hs = part.split(',').filter(Boolean); assert.equal(new Set(hs).size, hs.length, `a maker twice in one section: ${heads}`); }
  assert.deepEqual([...new Set(heads.filter((h) => h !== '|'))], ['demo', 'demo b'], `makers: ${heads}`);
  await p.screenshot({ path: `${out}/all-${w}.png`, fullPage: false });
  // search covers every Shielded model
  await p.getByRole('searchbox', { name: 'Find a model' }).fill('coder');
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 1).catch(async (e) => { throw new Error(`expected 1 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  assert.match(await sh.first().innerText(), /Shielded sim 11 Coder/);
  await p.getByRole('searchbox', { name: 'Find a model' }).fill('');
  // chips
  const chip = (name) => p.locator('.picker-filters').getByRole('button', { name, exact: true });
  await chip('Coding').click();
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 1).catch(async (e) => { throw new Error(`expected 1 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  await chip('Coding').click();
  await chip('Reasoning').click();
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 4).catch(async (e) => { throw new Error(`expected 4 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  await chip('Reasoning').click();
  await chip('Post-quantum').click();
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 0).catch(async (e) => { throw new Error(`expected 0 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  await chip('Post-quantum').click();
  for (let k = 0; k < 3 && await p.locator('.picker-pop').count(); k++) await p.keyboard.press('Escape');
  await p.locator('.picker-pop').waitFor({ state: 'detached' });
  // opened again: back to the recommended view
  await p.locator('.model-btn').click();
  await p.waitForFunction((n) => document.querySelectorAll('.sh-opt').length === n, 8).catch(async (e) => { throw new Error(`expected 8 Shielded rows, saw ${await sh.count()} (${(await sh.allInnerTexts()).map((t) => t.split('\n')[0]).join(' / ')})`); });
  const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(over <= 0, `wider than the screen by ${over}px`);
  console.log(`ok ${w}: 8 recommended, all 12 by maker in ${showMs} ms, search and chips`);
  await ctx.close();
}
await b.close();
assert.deepEqual(errors, []);
console.log('shieldmore: ok');
