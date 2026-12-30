// E2E (demo stack): encrypted backup on one browser, restore on a fresh one; disappearing chats stay out; default timer.
// Usage: node tests/browser/backup.mjs <appUrl> <outDir>
import { showChecks } from './_look.mjs';
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem, waitCredits, settingsPage } from './_acct.mjs';
import { setTtl, ttlText } from './_ttl.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-backup';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const r = {};
const errors = [];
async function device(width = 1280) {
  const ctx = await b.newContext({ viewport: { width, height: 860 }, acceptDownloads: true, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('dialog', (d) => d.accept());
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return { ctx, p };
}
const titles = (p) => p.locator('.history .hist > span:first-child').allInnerTexts();
async function ask(p, text) {
  await p.keyboard.press('Control+Shift+O');
  await p.locator('textarea').fill(text);
  await p.keyboard.press('Control+Enter'); // on a phone Return is a new line
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
}
const drawer = async (p) => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };
const settings = async (p) => { await drawer(p); await settingsPage(p, 'Back up, restore, import'); }; // APP-look: Settings > Back up, restore, import

// ---- device A: two kept chats, one disappearing chat ----
const A = await device();
await ask(A.p, 'keep this one: orchard plan');
await ask(A.p, 'keep this too: bicycle repair');
await A.p.keyboard.press('Control+Shift+O');
await setTtl(A.p, '1h');
await A.p.locator('textarea').fill('this one disappears: lighthouse');
await A.p.keyboard.press('Control+Enter');
await A.p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
await A.p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
assert.equal((await titles(A.p)).length, 3);
const balA = Number((await A.p.locator('.acct-row').getAttribute('data-credits')).match(/\d+/)[0]);

await settings(A.p);
await A.p.getByRole('button', { name: 'Back up (encrypted file)' }).click();
await A.p.getByRole('button', { name: 'Encrypt backup' }).click();
await A.p.getByText(/at least 12/).last().waitFor(); // empty passphrase refused
await A.p.getByRole('button', { name: 'Generate a passphrase' }).click();
const pass = await A.p.locator('#bk-pass').inputValue();
assert.match(pass, /^([a-z2-9]{4}-){5}[a-z2-9]{4}$/);
await A.p.getByLabel(/Include my \d+ unspent credit/).check();
await A.p.screenshot({ path: `${out}/57-backup-form-desktop.png` });
// U-savefile: encrypting takes seconds, so the file is saved by a tap on a link afterwards, never by the first tap.
let early = false;
A.p.once('download', () => { early = true; });
await A.p.getByRole('button', { name: 'Encrypt backup' }).click();
await A.p.getByText(/Encrypted backup ready: 2 chats, \d+ credits; 1 disappearing chat left out/).waitFor({ timeout: 60000 });
await A.p.waitForTimeout(6000); // longer than the old link lived (5 s)
assert.equal(early, false, 'download started before the tap on Save backup file');
const dl = A.p.waitForEvent('download');
await A.p.getByRole('link', { name: /^Save backup file \(\d+ KB\)$/ }).click();
const file = `${out}/backup.r0backup.json`;
await (await dl).saveAs(file);
await A.p.getByText(/Backup file handed to your browser: 2 chats/).waitFor();
const dl2 = A.p.waitForEvent('download');
await A.p.getByRole('link', { name: /^Save again/ }).click();
assert.equal(fs.readFileSync(await (await dl2).path(), 'utf8'), fs.readFileSync(file, 'utf8'), 'Save again gave another file');
await A.p.screenshot({ path: `${out}/58-backup-saved-desktop.png` });
// NIGHT-54b: credits do not sync; after the file is saved, they can be removed here so they live on one device only.
const move = A.p.getByRole('button', { name: new RegExp(`^Remove the ${balA} credits? in this file from this device$`) });
await move.waitFor();
await A.p.getByText(/Moving these credits to another device\? Restore this file there first/).waitFor();
await move.click(); // the confirm dialog is accepted
await A.p.getByText(new RegExp(`Removed ${balA} credits? from this device\\. They are in the backup file`)).waitFor({ timeout: 10000 });
assert.equal(await move.count(), 0, 'the remove button stayed after removing');
await A.p.keyboard.press('Escape');
await A.p.waitForFunction(() => /^0\b|\b0 credits/.test(document.querySelector('.acct-row')?.getAttribute('data-credits') ?? ''), null, { timeout: 10000 });
r.moved = balA;
await drawer(A.p); await settingsPage(A.p, 'Disappearing chats'); // APP-look: the default timer is Settings > Disappearing chats
const text = fs.readFileSync(file, 'utf8');
for (const s of ['orchard', 'bicycle', 'lighthouse']) assert.ok(!text.includes(s), 'plaintext in backup: ' + s);
assert.equal(JSON.parse(text).kind, 'r0-vault-backup');
r.backup = { bytes: text.length, credits: balA };

// default timer for new chats
await A.p.getByRole('group', { name: 'New chats disappear after:' }).getByRole('button', { name: '1d' }).click();
await A.p.keyboard.press('Escape');
await A.p.keyboard.press('Control+Shift+O');
assert.match(await ttlText(A.p), /^Gone in 1 day/); // APP-look: the timer's chip in the box
r.defaultTimer = 'new chat starts with 1d';
await A.ctx.close();

// ---- device B: fresh browser, restore ----
const B = await device(390);
await waitCredits(B.p, { min: 1 }, 15000); // today's free credits arrive first
const balB0 = Number((await B.p.locator('.acct-row').getAttribute('data-credits')).match(/\d+/)[0]);
await settings(B.p);
await B.p.getByRole('button', { name: 'Restore from a backup' }).click();
await B.p.getByLabel('Backup file').setInputFiles(file);
await B.p.locator('#bk-open').fill('wrong passphrase here');
await B.p.getByRole('button', { name: 'Restore', exact: true }).click();
await B.p.getByText('Wrong passphrase, or the file was changed.').waitFor({ timeout: 60000 });
await B.p.screenshot({ path: `${out}/59-restore-wrong-mobile.png` });
await B.p.locator('#bk-open').fill(pass);
await B.p.getByRole('button', { name: 'Restore', exact: true }).click();
await B.p.getByText(/Restored: 2 chats added/).waitFor({ timeout: 60000 });
await B.p.screenshot({ path: `${out}/60-restore-done-mobile.png` });
await B.p.keyboard.press('Escape');
const balB = Number((await B.p.locator('.acct-row').getAttribute('data-credits')).match(/\d+/)[0]);
assert.equal(balB, balB0 + balA, `credits after restore ${balB} != ${balB0} + ${balA}`);
await drawer(B.p);
const t = await titles(B.p);
assert.deepEqual(t.slice().sort(), ['keep this one: orchard plan', 'keep this too: bicycle repair']);
// the restored chat opens with its answer and receipt
await drawer(B.p);
await B.p.locator('.history .hist').filter({ hasText: 'orchard' }).first().click();
await B.p.getByRole('button', { name: 'Receipt' }).first().waitFor();
// review 97e: the answer's stored checks are marked as coming from the file
await showChecks(B.p, B.p.locator('.msg.assistant').first()); // APP-look: More > Show checks
const restoredRow = B.p.locator('.vpanel li').filter({ hasText: 'Restored from a file' }).first();
await restoredRow.waitFor({ timeout: 10000 });
assert.match(await restoredRow.innerText(), /an encrypted backup restored on \d{4}-\d{2}-\d{2}\. The checks shown here were run by the device that made the file/);
await restoredRow.scrollIntoViewIfNeeded();
await B.p.screenshot({ path: `${out}/restored-checks-mobile.png` });
r.restoredMark = true;
// restoring again adds nothing
await settings(B.p);
await B.p.getByRole('button', { name: 'Restore from a backup' }).click();
await B.p.getByLabel('Backup file').setInputFiles(file);
await B.p.locator('#bk-open').fill(pass);
await B.p.getByRole('button', { name: 'Restore', exact: true }).click();
await B.p.getByText(/Restored: 0 chats added, 2 already here/).waitFor({ timeout: 60000 });
r.restore = { chats: t.length, credits: `${balB0} + ${balA}` };
await B.ctx.close();
await b.close();
assert.deepEqual(errors.filter((e) => !/favicon|402|403|429/.test(e)), []);
console.log(JSON.stringify(r, null, 1));
