// U-doclive (production, live): a chat on each named model where a short document is attached to the SECOND
// message (U-docturn). The answer must use a fact that is only in the document. Paid with operator credits from an
// encrypted backup (tools/operator-credits.ts), never the public free tier.
//   node tests/browser/prod-doclive.mjs /tmp/r0-op [out dir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const restore = process.argv[2], out = process.argv[3] ?? '/tmp/r0-doclive';
if (!restore) { console.error('usage: prod-doclive.mjs <operator credits dir> [out]'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const url = 'https://app.r0.computer/';
const MODELS = ['Qwen 3.6 35B A3B', 'gpt-oss 120B'];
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
  await p.locator('textarea').fill('I will send you a delivery note next. For now, reply with one word: ready');
  await p.locator('.send').click();
  const a1 = await done(0);
  await p.locator('input[type=file]').first().setInputFiles({ name: 'delivery-note.txt', mimeType: 'text/plain', buffer: Buffer.from(NOTE) });
  await p.locator('.doc-chip').first().waitFor();
  await p.locator('textarea').fill('What is the warehouse code in the attached note? Reply with the code only.');
  await p.locator('.send').click();
  const a2 = await done(1);
  const ok = /KESTREL-41/.test(a2);
  results.push({ model: name, first: a1.slice(0, 40).replace(/\s+/g, ' '), usedDoc: ok });
  await p.screenshot({ path: `${out}/${name.replace(/\W+/g, '-')}.png` });
  console.log(`${name}: ${ok ? 'the answer used the document' : 'NOT used'} (${a2.slice(0, 80).replace(/\s+/g, ' ')})`);
}
await b.close();
assert.deepEqual(errors.filter((e) => /TypeError|is not a function/.test(e)), []);
assert.ok(results.every((r) => r.usedDoc), JSON.stringify(results));
console.log('prod-doclive: ok');
