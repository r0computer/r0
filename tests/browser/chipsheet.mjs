// U-badge (demo stack): in the model list, a row's status chip opens that model's verification sheet and does not pick
// the model; the rest of the row picks it. Same with the keyboard (Enter and Space on each). The header pill opens the
// sheet of the current model. Tap areas are 44 px high. Run on WebKit 390x844 and Chromium 1280.
// usage: node tests/browser/chipsheet.mjs <app url> <out dir>   (R0_BROWSER / R0_DEVICE as usual)
import { chromium, browserName } from './_browser.mjs';
import { everyCheck } from './_acct.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-chip';
fs.mkdirSync(out, { recursive: true });
const phone = process.env.R0_DEVICE === 'iphone', tag = `${browserName}-${phone ? 'phone' : 'desktop'}`;
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
// the second model's report is held back once, to see the chip while its check runs
let hold = true, release; const held = new Promise((r) => { release = r; });
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
const press = (l) => (phone ? l.tap() : l.click());
const tapAt = (x, y) => (phone ? p.touchscreen.tap(x, y) : p.mouse.click(x, y));
const chosen = async () => (await p.locator('.model-btn .model-name').innerText()).trim();
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
p.setDefaultTimeout(8000); // a miss shows quickly
const pop = p.locator('.picker-pop'), dlg = p.getByRole('dialog');
// APP-look: the row shows the model's short name in bold; the tags (context, credits) sit under it in .opt-name too
const row = (n) => p.locator('.picker-opt').filter({ has: p.locator('.opt-name b', { hasText: new RegExp(`^${esc(n)}$`) }) });
const gone = (l) => l.waitFor({ state: 'detached', timeout: 5000 });

// 1. the list while checks run: the chip works then too
await ctx.route('**/*', async (r) => { if (hold && r.request().method() === 'POST') await held; await r.continue().catch(() => {}); });
await press(p.locator('.model-btn')); await pop.waitFor();
const first = await chosen();
const names = (await p.locator('.opt-name b').allInnerTexts()).map((t) => t.trim()); // APP-look: the name without its tags
const other = names.find((n) => n !== first); assert.ok(other, 'needs two models');
const chip = row(other).getByRole('button', { name: `Verification details for ${other}` });
assert.match(await chip.innerText(), /Checking/);
await press(chip); await dlg.waitFor();
await dlg.getByRole('heading', { name: 'Checking…' }).waitFor();
hold = false; release(); // the result appears in the open sheet
await dlg.getByRole('heading', { name: /^(Demo mode:|Verified)/ }).waitFor({ timeout: 30000 });
assert.equal(await chosen(), first, 'the chip does not pick the model');
// APP-look: the operator, the list of checks and the model's name stand on the sheet's "Every check, one by one" page
await everyCheck(p);
assert.match(await dlg.innerText(), /Hardware operator:/); assert.ok(await dlg.locator('.checks.plain > li').count() > 0, 'checks are listed');
assert.ok((await dlg.innerText()).includes(other), 'the sheet names the model');
await p.waitForTimeout(300);
await p.screenshot({ path: `${out}/${tag}-sheet.png`, caret: 'initial' });
await press(dlg.getByRole('button', { name: 'Back', exact: true })); await dlg.locator('.ck-top').waitFor(); // APP-look: back to the sheet's first level
// 2. closing goes back to the list, nothing picked
await press(dlg.getByRole('button', { name: 'Close' })); await gone(dlg);
assert.equal(await pop.count(), 1, 'the list is still there'); assert.equal(await chosen(), first);
await p.screenshot({ path: `${out}/${tag}-list.png`, caret: 'initial' });
await press(chip); await dlg.waitFor(); await p.keyboard.press('Escape'); await gone(dlg);
assert.equal(await pop.count(), 1, 'Escape closes only the sheet');
// 3. tap area: 44 px high around the chip, all of it the chip's; the row next to it is the row's
const hit = async (l) => l.evaluate((el) => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(), x = r.left + r.width / 2, own = (y) => { const t = document.elementFromPoint(x, y); return t === el || el.contains(t); }; let n = 0; for (let y = r.top - 40; y <= r.bottom + 40; y++) if (own(y)) n++; return { h: n, w: r.width }; });
for (const [what, l] of [['chip', chip], ['last chip', p.locator('.hw-btn').last()]]) { const h = await hit(l); assert.ok(h.h >= 43 && h.w >= 44, `${what} tap area ${JSON.stringify(h)}`); }
// 4. the bottom edge of the tap area still opens the sheet, not the model
// APP-look: the chip itself is now 44 px high (before, a smaller chip had a larger tap area around it), so the bottom
// edge is found by testing points rather than at a fixed 8 px under the chip's box
{ await chip.evaluate((el) => el.scrollIntoView({ block: 'center' })); const r = await chip.boundingBox();
  const bottom = await chip.evaluate((el) => { const b = el.getBoundingClientRect(), x = b.left + b.width / 2; let y = b.bottom + 40; while (y > b.top) { const t = document.elementFromPoint(x, y); if (t === el || el.contains(t)) return y; y--; } return -1; });
  assert.ok(bottom > 0, 'no tap area found'); await tapAt(r.x + r.width / 2, bottom - 1); await dlg.waitFor(); assert.equal(await chosen(), first); }
// 5. Use this model
await press(dlg.getByRole('button', { name: 'Use this model' })); await gone(dlg); await gone(pop);
assert.equal(await chosen(), other);
// 6. anywhere else on the row picks: the name, then the tags
await press(p.locator('.model-btn')); await pop.waitFor(); await press(row(first).locator('.opt-name')); await gone(pop); assert.equal(await chosen(), first);
assert.equal(await dlg.count(), 0);
await press(p.locator('.model-btn')); await pop.waitFor(); await press(row(other).locator('.opt-tags .tag').first()); await gone(pop); assert.equal(await chosen(), other);
// 7. keyboard: Enter and Space on the chip open the sheet, on the row pick the model
for (const key of ['Enter', 'Space']) {
  const from = await chosen(), to = from === first ? other : first;
  const go = async () => { await p.locator('.model-btn').focus(); await p.keyboard.press('Enter'); await pop.waitFor(); await p.waitForFunction(() => document.activeElement?.classList.contains('picker-list')); const live = (await p.locator('.picker-opt .opt-name b').allInnerTexts()).map((t) => t.trim()); const d = live.indexOf(to) - live.indexOf(from); /* APP-look: the order of the list can change with the pick, so count in the open list */ for (let i = 0; i < Math.abs(d); i++) await p.keyboard.press(d > 0 ? 'ArrowDown' : 'ArrowUp'); await p.waitForFunction((t) => document.querySelector('.picker-opt.hi .opt-name b')?.textContent.trim() === t, to); }; // APP-look: the name in bold
  await go();
  await p.keyboard.press('ArrowRight');
  assert.match(await p.evaluate(() => document.activeElement.getAttribute('aria-label') ?? ''), new RegExp(`^Verification details for ${esc(to)}:`));
  await p.keyboard.press(key); await dlg.waitFor(); assert.equal(await chosen(), from, `${key} on the chip does not pick`);
  await p.keyboard.press('Escape'); await gone(dlg);
  assert.ok(await p.evaluate(() => document.activeElement.classList.contains('hw-btn')), 'focus is back on the chip');
  await p.keyboard.press('ArrowLeft'); assert.ok(await p.evaluate(() => document.activeElement.classList.contains('picker-list')), 'back in the list');
  await p.keyboard.press(key); await gone(pop); assert.equal(await dlg.count(), 0); assert.equal(await chosen(), to, `${key} on the row picks`);
}
// 8. the header pill: its own button, named after the model, 44 px high, pointer and keyboard
const pill = p.getByRole('button', { name: `Verification details for ${await chosen()}` });
assert.equal(await pill.count(), 1); assert.ok((await hit(pill)).h >= 43, 'pill tap area');
const now = await chosen();
// APP-look: on a computer (761 px and wider) the pill's check sheet is the column on the right, on a phone a sheet
const pillSheet = (await p.evaluate(() => innerWidth >= 761)) ? p.locator('aside.receipt-col') : dlg;
const inSheet = () => p.waitForFunction(() => document.activeElement?.closest('.receipt-col, [role=dialog]')); // the column takes focus a moment after it shows; Escape works from inside it
await press(pill); await pillSheet.waitFor(); await inSheet(); assert.equal(await pillSheet.getByRole('button', { name: 'Use this model' }).count(), 0); await p.keyboard.press('Escape'); await gone(pillSheet);
for (const key of ['Enter', 'Space']) { await pill.focus(); await p.keyboard.press(key); await pillSheet.waitFor(); await inSheet(); await p.keyboard.press('Escape'); await gone(pillSheet); }
assert.equal(await chosen(), now); assert.equal(await pop.count(), 0);
console.log(JSON.stringify({ ok: tag, first, other, errors }));
await b.close();
if (errors.length) process.exit(1);
