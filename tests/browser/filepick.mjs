// U-filepick: every visible file field uses r0's own words, never the browser's, with the browser in Turkish and German:
// the proof site's receipt checker, the app's verify page (two), the restore form and the message box's attach button.
// Usage: filepick.mjs <app url> [out dir]   (R0_PROOF=<proof url> adds the proof site)
import { openTools } from './_look.mjs';
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const [U = 'http://127.0.0.1:14173/', OUT = '/tmp/fpk'] = process.argv.slice(2), P = process.env.R0_PROOF;
fs.mkdirSync(OUT, { recursive: true });
const b = await chromium.launch();
const json = (name, x = '{"a":1}') => ({ name, mimeType: 'application/json', buffer: Buffer.from(x) });
/** Every file input must be clipped to a pixel (so its own text cannot show); its label is a button of 44 px. */
async function fields(page, want) {
  const all = await page.evaluate(() => [...document.querySelectorAll('input[type=file]')].map((i) => {
    const r = i.getBoundingClientRect(), s = getComputedStyle(i), l = i.labels[0], lr = l?.getBoundingClientRect();
    return { w: r.width, h: r.height, clipped: s.clip !== 'auto' && s.overflow !== 'visible', shown: s.display !== 'none' && s.visibility !== 'hidden', label: (l?.textContent.trim() || l?.getAttribute('aria-label')) ?? '', lw: lr?.width, lh: lr?.height };
  }));
  for (const f of all) assert.ok(f.w <= 1 && f.h <= 1 && f.clipped && f.shown, 'the native field is visible or not reachable: ' + JSON.stringify(f));
  for (const w of want) { const f = all.find((x) => x.label === w); assert.ok(f, `no field "${w}" in ${JSON.stringify(all)}`); if (w.startsWith('Choose')) assert.ok(f.lh >= 44, w + ' is too small'); }
}
/** Name, keyboard, the click that opens the chooser, the file name, a dropped file, a wrong drop. */
async function field(page, label, drop) {
  const input = page.getByLabel(label), box = page.locator('.filepick', { has: input }), status = box.getByRole('status');
  assert.equal(await status.innerText(), 'No file chosen');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), box.locator('label').click()]);
  await fc.setFiles(json('makbuz-ş.json')); await status.getByText('makbuz-ş.json').waitFor();
  await input.evaluate((e) => e.blur()); await page.keyboard.press('Tab'); await input.focus(); assert.ok(await input.evaluate((e) => e === document.activeElement), 'reachable by keyboard');
  assert.notEqual(await box.locator('label').evaluate((e) => getComputedStyle(e).outlineStyle), 'none', 'focus ring on the button');
  if (!drop) return;
  const dt = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(['{"b":1}'], 'dropped.json', { type: 'application/json' })); return d; });
  await box.dispatchEvent('dragover', { dataTransfer: dt }); assert.match(await box.getAttribute('class'), /over/);
  await box.dispatchEvent('drop', { dataTransfer: dt }); await status.getByText('dropped.json').waitFor(); assert.doesNotMatch(await box.getAttribute('class'), /over/);
}
async function run(locale, width, height) {
  const ctx = await b.newContext({ locale, viewport: { width, height } }), page = await ctx.newPage(), errors = [], tag = `${locale}-${width}`;
  page.on('pageerror', (e) => errors.push(String(e)));
  assert.equal(await page.evaluate(() => navigator.language), locale);
  const shot = (n) => browserName === 'chromium' ? page.screenshot({ path: `${OUT}/${n}-${tag}.png` }) : undefined;
  const flat = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
  if (P) for (const path of ['check/', '']) {
    await page.goto(new URL(path, P).href); await page.locator('#rc-file').waitFor({ state: 'attached' });
    await fields(page, ['Choose receipt file']); if (path) await shot('proof');
    await field(page, 'Choose receipt file', true); await page.locator('#check .result').getByText('not an r0 receipt').waitFor(); await flat();
  }
  await page.goto(U + '#/verify'); await page.getByLabel('Choose receipt file').waitFor({ state: 'attached' });
  await fields(page, ['Choose receipt file', 'Choose downloaded r0 file']); await shot('verify');
  await field(page, 'Choose receipt file', true); await flat();
  await field(page, 'Choose downloaded r0 file', false);
  await page.goto(U); await page.reload(); await page.getByText('Skip intro').click(); await page.getByText('Start without a lock').click();
  // APP-look: the message box's file field is opened by Tools > File (a tile that is its label)
  await page.locator('.composer input[type=file]').waitFor({ state: 'attached' }); await fields(page, []); // the message box: no native field shows
  await openTools(page); await fields(page, []);
  const attach = page.locator('.tools .tools-tile').filter({ hasText: /^File/ }); await attach.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
  assert.ok(await attach.evaluate((e) => e === document.activeElement), 'File is reachable by keyboard');
  assert.notEqual(await attach.evaluate((e) => getComputedStyle(e).outlineStyle), 'none', 'the attach button shows the focus');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), attach.click()]); await fc.setFiles({ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await page.getByText('a.txt').first().waitFor();
  if (width < 700) await page.getByLabel('Menu', { exact: true }).click();
  await acctItem(page, 'Settings'); await page.getByRole('button', { name: 'Restore from a backup' }).click();
  await page.getByLabel('Choose backup file').waitFor({ state: 'attached' }); await fields(page, ['Choose backup file']);
  await page.locator('.filepick').scrollIntoViewIfNeeded(); await shot('restore');
  await field(page, 'Choose backup file', true); await page.getByText('This is not an r0 backup file.').waitFor(); await flat();
  assert.deepEqual(errors, []); await ctx.close();
}
try {
  await Promise.all([run('tr-TR', 390, 844), run('de-DE', 390, 844), run('tr-TR', 1280, 900), run('de-DE', 1280, 900)]);
  console.log('filepick: ok', browserName);
} finally { await b.close(); }
