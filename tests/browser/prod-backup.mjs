// Production check without model requests: Settings > Back up makes an encrypted file in the browser (no network
// request carries it), and a fresh browser restores it with the passphrase.
// Usage: node tests/browser/prod-backup.mjs [appUrl] [outDir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const out = process.argv[3] ?? '/tmp/r0-prod-backup';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
async function device() {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText(/Start without a lock|Device key only/).first().click();
  await p.locator('.badge').filter({ hasText: /Verified|Demo mode/ }).waitFor({ timeout: 60000 });
  await acctItem(p, 'Settings');
  return { ctx, p };
}
const A = await device();
// let the background enclave checks of the other models finish, so any request seen below comes from the backup
await A.p.waitForLoadState('networkidle');
await A.p.waitForTimeout(3000);
await A.p.waitForLoadState('networkidle');
const posted = [];
A.p.on('request', (q) => { if (q.method() !== 'GET') posted.push(q.url()); });
await A.p.getByRole('button', { name: 'Back up (encrypted file)' }).click();
await A.p.getByRole('button', { name: 'Generate a passphrase' }).click();
const pass = await A.p.locator('#bk-pass').inputValue();
await A.p.getByRole('button', { name: 'Encrypt backup' }).click();
const dl = A.p.waitForEvent('download');
await A.p.getByRole('link', { name: /^Save backup file/ }).click({ timeout: 60000 });
const file = `${out}/prod.r0backup.json`;
await (await dl).saveAs(file);
await A.p.getByText(/Backup file handed to your browser/).waitFor();
assert.deepEqual(posted, [], 'backup made a POST request');
assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).kdf.N, 2 ** 17);
await A.ctx.close();
const B = await device();
await B.p.getByRole('button', { name: 'Restore from a backup' }).click();
await B.p.getByLabel('Backup file').setInputFiles(file);
await B.p.locator('#bk-open').fill(pass);
await B.p.getByRole('button', { name: 'Restore', exact: true }).click();
await B.p.getByText(/Restored: 0 chats added/).waitFor({ timeout: 60000 });
await B.p.screenshot({ path: `${out}/prod-restore.png` });
await b.close();
assert.deepEqual(errors, []);
console.log(JSON.stringify({ ok: true, kdfN: 2 ** 17, postsDuringBackup: posted.length }));
