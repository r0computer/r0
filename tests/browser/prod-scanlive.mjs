// U-imagelive part 2 (production, live): a scanned PDF page with small print (no text layer) on a model that reads
// images; the app sends the page as a picture (U-scanpdf). The answer must read clause 24. Paid with operator credits from an
// encrypted backup (tools/operator-credits.ts), never the public free tier.
//   node tests/browser/prod-scanlive.mjs /tmp/r0-op <scan.pdf> [out dir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const restore = process.argv[2], scan = process.argv[3], out = process.argv[4] ?? '/tmp/r0-scanlive';
if (!restore) { console.error('usage: prod-doclive.mjs <operator credits dir> [out]'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const url = 'https://app.r0.computer/';
const MODELS = ['Gemma 4 31B'];
const NOTE = 'Delivery note 7731\nThe warehouse code for this delivery is KESTREL-41.\nThe driver arrives on Thursday.\n';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 860 } });
p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.route('**/api/credits/free', (r) => r.abort());
await p.goto(url);
await p.getByText('Skip intro').click(); await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 120000 });
await acctItem(p, 'Settings');
await p.getByRole('button', { name: 'Restore from a backup' }).click();
await p.getByLabel('Backup file').setInputFiles(`${restore}/credits.r0backup.json`);
await p.locator('#bk-open').fill(fs.readFileSync(`${restore}/pass`, 'utf8').trim());
await p.getByRole('button', { name: 'Restore', exact: true }).click();
await p.getByText(/Restored: .*\d+ credits/).waitFor({ timeout: 120000 });
await p.keyboard.press('Escape');
await p.goto(url);
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 120000 });
const done = async (n) => { await p.locator('.msg.assistant').nth(n).getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 180000 }); return (await p.locator('.msg.assistant').nth(n).innerText()).trim(); };
const results = [];
for (const name of MODELS) {
  await p.getByRole('button', { name: 'New chat', exact: true }).click();
  await p.locator('.model-btn').click();
  const opt = p.locator('.picker-opt').filter({ hasText: name });
  assert.equal(await opt.count(), 1, `${name}: ${await opt.count()} options`);
  await opt.click();
  await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 120000 });
  await p.locator('.composer input[type=file]').setInputFiles(scan);
  await p.locator('.img-chip').first().waitFor({ timeout: 60000 });
  await p.screenshot({ path: `${out}/attached.png` });
  await p.locator('textarea').fill('This is a scanned page. In clause 24, what is the deposit amount and within how many days is it returned? Answer in one short line.');
  await p.locator('.send').click();
  const a2 = await done(0), a1 = '';
  const ok = /1[,.]?850/.test(a2) && /21/.test(a2);
  results.push({ model: name, first: a1.slice(0, 40).replace(/\s+/g, ' '), usedDoc: ok });
  await p.screenshot({ path: `${out}/${name.replace(/\W+/g, '-')}.png` });
  console.log(`${name}: ${ok ? 'read the small print' : 'did NOT read it'} (${a2.slice(0, 80).replace(/\s+/g, ' ')})`);
}
await b.close();
assert.deepEqual(errors.filter((e) => /TypeError|is not a function/.test(e)), []);
assert.ok(results.every((r) => r.usedDoc), JSON.stringify(results));
console.log('prod-scanlive: ok');
