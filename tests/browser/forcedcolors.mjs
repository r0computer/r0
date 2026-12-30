// U-forced: Windows High Contrast (forced colors). The browser drops backgrounds and replaces colours, so a state that
// only a background or tint showed disappears. Checks, with forced colors on, that keyboard focus in the account menu,
// an on/off toggle, the current and the highlighted model in the picker, and the intro step can still be seen.
// Pixel checks compare screenshots of the same element in two states (identical bytes = nothing to see).
// Usage: node tests/browser/forcedcolors.mjs <appUrl> [outDir]   (exit 1 on any state that cannot be seen)
import { openTools } from './_look.mjs';
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2];
if (!url) { console.error('usage: forcedcolors.mjs <appUrl> [outDir]'); process.exit(1); }
const out = process.argv[3]; if (out) fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const fails = [], errors = [];
for (const viewport of [{ width: 1280, height: 820 }, { width: 390, height: 844 }]) {
  const tag = viewport.width;
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(`${tag}: ${e}`));
  // a fresh profile on production may find this address's free credits already claimed today (429): not a fault here
  const claim429 = []; p.on('response', (r) => { if (r.status() === 429 && r.url().includes('/credits/free')) claim429.push(r.url()); });
  p.on('console', (m) => { if (m.type() === 'error' && !(m.text().includes('status of 429') && claim429.length)) errors.push(`${tag}: ${m.text()}`); });
  await p.emulateMedia({ forcedColors: 'active' });
  const shot = (loc) => loc.screenshot({ caret: 'initial', animations: 'disabled' });
  const differ = async (name, loc, a, bb) => { await a(); await p.waitForTimeout(150); const x = await shot(loc); await bb(); await p.waitForTimeout(150); const y = await shot(loc); if (x.equals(y)) fails.push(`${tag}: ${name} looks the same in both states`); };

  await p.goto(url);
  await p.getByText('Skip intro').waitFor();
  await p.evaluate(() => document.fonts.ready);
  if (tag > 379) { // the step dots (hidden below 380 px, where "Step 1 of 3" says it)
    const dots = p.locator('.dots');
    await differ('intro step dots', dots, async () => {}, async () => { await p.getByRole('button', { name: 'Next' }).click(); await p.getByText('Step 2 of 3').waitFor(); });
  }
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly|Not verified/ }).waitFor({ timeout: 30000 });

  // a switch behind the plus (APP-look: the toggles moved into Tools): on and off must look different
  const inc = p.locator('.tools [role=switch]').filter({ hasText: /^Incognito/ });
  await differ('Incognito switch on/off', inc, async () => { await openTools(p); },
    async () => { await inc.click(); await p.locator('.tools').waitFor({ state: 'detached' }); await openTools(p); await p.waitForFunction(() => [...document.querySelectorAll('.tools [role=switch]')].some((e) => /^Incognito/.test(e.textContent) && e.getAttribute('aria-checked') === 'true')); }); // (a switch of chat closes the panel)
  await inc.click(); if (await p.locator('.tools').count()) await p.keyboard.press('Escape');

  // model picker: the current model and the keyboard-highlighted one must be marked
  await p.locator('.model-btn').click();
  await p.locator('.picker-opt').nth(1).waitFor();
  const st = await p.evaluate(() => [...document.querySelectorAll('.picker-opt')].map((e) => ({ sel: e.classList.contains('sel'), hi: e.classList.contains('hi'), border: getComputedStyle(e).borderTopColor, outline: getComputedStyle(e).outlineStyle })));
  const sel = st.find((x) => x.sel), other = st.find((x) => !x.sel);
  if (!sel || !other) fails.push(`${tag}: picker has no current model to compare (${JSON.stringify(st)})`);
  else if (sel.border === other.border) fails.push(`${tag}: current model in the picker has the same border as the others (${sel.border})`);
  await p.keyboard.press('ArrowDown'); await p.waitForTimeout(150);
  const hi = await p.evaluate(() => { const e = document.querySelector('.picker-opt.hi'); return e && getComputedStyle(e).outlineStyle; });
  if (hi === null) fails.push(`${tag}: no highlighted picker row after ArrowDown`);
  else if (hi === 'none') fails.push(`${tag}: keyboard-highlighted picker row has no outline`);
  if (out) await p.screenshot({ path: `${out}/picker-${tag}.png`, caret: 'initial' });
  await p.keyboard.press('Escape');

  // account menu by keyboard: the focused item must look different from the same item without focus
  const menuBtn = p.getByRole('button', { name: 'Menu', exact: true });
  if (await menuBtn.isVisible().catch(() => false)) { await menuBtn.click(); await p.waitForTimeout(300); }
  await p.locator('.acct-row').focus(); await p.keyboard.press('Enter');
  await p.locator('.acct-menu [role="menuitem"]').nth(1).waitFor();
  const first = p.locator('.acct-menu [role="menuitem"]').first();
  await p.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem');
  await differ('focused account menu item', first, async () => { await first.focus(); }, async () => { await p.keyboard.press('ArrowDown'); });
  if (out) { await first.focus(); await p.screenshot({ path: `${out}/menu-${tag}.png`, caret: 'initial' }); }
  await p.keyboard.press('Escape');
  await ctx.close();
}
await b.close();
console.log(JSON.stringify({ ok: !fails.length && !errors.length, fails, errors }, null, 1));
process.exit(fails.length || errors.length ? 1 : 0);
