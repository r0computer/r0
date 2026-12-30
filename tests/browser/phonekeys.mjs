// NIGHT-53a (demo stack): a new user on a phone typing with the on-screen keyboard. The backup passphrase field (also
// with Show on, a plain text field) and the code fields turn off capitals, autocorrect and suggestions; Return does the
// field's action (Encrypt backup, Restore, Use code, Join and sync, Import). A file whose passphrase was saved as a
// phone writes it ('Don’t … —', capital first letter) opens with the plain form typed in the hidden restore field, and
// says so. NIGHT-53b: Return saves the per-trade limit and moves from a persona's name to its instructions.
// Usage: node tests/browser/phonekeys.mjs <appUrl> <outDir>
import { tool } from './_look.mjs';
// APP-look: the persona picker and "Manage personas" are behind the plus (Tools > Persona)
const managePersonas = async (p) => { await tool(p, 'Persona'); await p.locator('.tools').getByRole('menuitem', { name: 'Manage personas' }).click(); };
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settingsPage, accountPage, acctItem } from './_acct.mjs';
// the shared creditsPage asks for the menu item named exactly "Credits", but the item's name carries the balance
const creditsPage = async (p, row) => {
  await acctItem(p, /^Credits/);
  const d = p.getByRole('dialog').last();
  await d.getByRole('heading', { name: 'Credits', exact: true }).waitFor();
  await d.locator('.srow').filter({ hasText: new RegExp('^\\s*' + row) }).first().click();
  await d.locator('.spage').first().waitFor();
  return d;
};
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-phonekeys';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const errors = [];
async function device() {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('dialog', (d) => d.accept());
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return { ctx, p };
}
// APP-look: Settings, Account and Credits show rows; the fields are on the rows' pages
const open = async (p, page, row) => { while (await p.locator('.sheet-bg').count()) { await p.keyboard.press('Escape'); await p.waitForTimeout(300); } await page(p, row); };
const attrs = (p, sel) => p.locator(sel).evaluate((e) => ({ cap: e.getAttribute('autocapitalize'), corr: e.getAttribute('autocorrect'), spell: e.getAttribute('spellcheck'), key: e.getAttribute('enterkeyhint') }));
const noChanges = (a, id) => { assert.equal(a.cap, 'off', id + ' autocapitalize'); assert.equal(a.corr, 'off', id + ' autocorrect'); assert.equal(a.spell, 'false', id + ' spellcheck'); assert.ok(a.key, id + ' enterkeyhint'); };
const r = {};

// ---- phone A: passphrase typed with Show on, as the phone's keyboard wrote it ----
const A = await device();
await open(A.p, settingsPage, 'Back up, restore, import');
await A.p.getByRole('button', { name: 'Back up (encrypted file)' }).click();
await A.p.getByRole('button', { name: 'Show', exact: true }).click();
assert.equal(await A.p.locator('#bk-pass').getAttribute('type'), 'text');
noChanges(await attrs(A.p, '#bk-pass'), 'bk-pass (shown)');
const asPhone = 'Don\u2019t forget \u2014 the dog';
await A.p.locator('#bk-pass').fill(asPhone);
await A.p.locator('#bk-pass').press('Enter'); // the keyboard's Done key
await A.p.getByText(/Encrypted backup ready/).waitFor({ timeout: 60000 });
const dl = A.p.waitForEvent('download');
await A.p.getByRole('link', { name: /^Save backup file/ }).click();
const file = `${out}/phone.r0backup.json`;
await (await dl).saveAs(file);
await A.p.screenshot({ path: `${out}/53a-backup-saved-phone.png` });
r.saved = 'Return encrypts';

// sync code and credit code: Return runs the action (a wrong code gives its sentence)
await open(A.p, settingsPage, 'Sync between devices'); // APP-look: Settings > Sync between devices
await A.p.getByRole('button', { name: 'I have a code from another device' }).click();
noChanges(await attrs(A.p, '#sync-code'), 'sync-code');
await A.p.locator('#sync-code').fill('r0sync-abcd');
await A.p.locator('#sync-code').press('Enter');
await A.p.getByText(/That is not a sync code/).waitFor({ timeout: 10000 });
r.sync = 'Return joins';
await open(A.p, accountPage, 'Advanced'); // APP-look: Account > Advanced
await A.p.locator('details.advanced summary').click().catch(() => {});
noChanges(await attrs(A.p, '#import-key'), 'import-key');
await A.p.locator('#import-key').fill('0x' + '1'.repeat(40));
await A.p.locator('#import-key').press('Enter');
await A.p.getByText(/This is a wallet address/).waitFor({ timeout: 10000 });
r.importKey = 'Return imports';
await open(A.p, creditsPage, 'I have a code'); // APP-look: Credits > I have a code
await A.p.getByRole('dialog').getByText('Have a code?').waitFor();
noChanges(await attrs(A.p, '#credit-code'), 'credit-code');
await A.p.locator('#credit-code').fill('r0c-AAAA-BBBB');
await A.p.locator('#credit-code').press('Enter');
await A.p.locator('.code-credits [role=status]').waitFor({ timeout: 15000 });
r.code = (await A.p.locator('.code-credits [role=status]').innerText()).slice(0, 80);

// ---- phone B: the same passphrase typed in the hidden restore field, as the same keys give it there ----
const B = await device();
await open(B.p, settingsPage, 'Back up, restore, import');
await B.p.getByRole('button', { name: 'Restore from a backup' }).click();
await B.p.getByLabel('Backup file').setInputFiles(file);
noChanges(await attrs(B.p, '#bk-open'), 'bk-open');
await B.p.locator('#bk-open').fill("don't forget -- the dog");
await B.p.locator('#bk-open').press('Enter'); // the keyboard's Go key
await B.p.getByText(/Restored: .*The passphrase matched with a capital first letter and curly quotes or long dashes/).waitFor({ timeout: 90000 });
await B.p.screenshot({ path: `${out}/53a-restored-phone.png` });
r.restored = 'plain form opened the phone-written file';
// NIGHT-53b: Return in the one-line fields outside a form: the per-trade limit saves, a persona's name moves on.
while (await B.p.locator('.sheet-bg').count()) { await B.p.keyboard.press('Escape'); await B.p.waitForTimeout(300); }
await open(B.p, settingsPage, 'Limit for one trade'); // APP-look: Settings > Limit for one trade
assert.equal(await B.p.locator('#trade-cap').getAttribute('enterkeyhint'), 'done');
await B.p.locator('#trade-cap').fill('40');
await B.p.locator('#trade-cap').press('Enter');
await B.p.getByText('Saved: 40 USDC.').waitFor({ timeout: 10000 });
r.tradeCap = 'Return saves';
while (await B.p.locator('.sheet-bg').count()) { await B.p.keyboard.press('Escape'); await B.p.waitForTimeout(300); }
await managePersonas(B.p);
await B.p.getByRole('dialog', { name: 'Personas' }).waitFor();
await B.p.getByRole('button', { name: 'New persona' }).click();
assert.equal(await B.p.locator('#pn').getAttribute('enterkeyhint'), 'next');
await B.p.locator('#pn').fill('Reviewer');
await B.p.locator('#pn').press('Enter');
assert.equal(await B.p.evaluate(() => document.activeElement?.id), 'pp');
r.personaName = 'Return moves to the instructions';
assert.deepEqual(errors, []);
console.log(JSON.stringify(r, null, 1));
console.log('phonekeys: ok');
await b.close();
