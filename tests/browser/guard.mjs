// E2E (demo stack): prompt guard. A message with a card number and an email is stopped before anything leaves the
// page; "Remove from message" redacts in place; "Send anyway" sends; a document with a key is caught; the Settings
// toggle turns the check off. Usage: node tests/browser/guard.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-guard';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const SEED = 'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title';
const b = await chromium.launch();
const errors = [];
const r = {};

async function open(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  // U4: the check can be done before the startup free-credit claim; wait for it so only message traffic is counted.
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 });
  return p;
}
const answered = async (p, n) => { await p.locator('.msg.assistant').nth(n - 1).getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 }); await p.locator('.send:not(.stop)').waitFor(); };

// desktop
const p = await open({ width: 1280, height: 820 }, false);
const sent = [];
p.on('request', (q) => { if (q.method() === 'POST') sent.push(q.url()); });
await p.locator('textarea').fill('Please charge my card 4242 4242 4242 4242 and mail the receipt to jane.doe@example.com');
let before = sent.length;
await p.keyboard.press('Control+Enter');
await p.getByText('Check before sending').waitFor();
await p.waitForTimeout(500);
assert.equal(sent.length, before, 'a request left the page while the guard was open');
const panel = await p.locator('.guard').innerText();
assert.match(panel, /a card number \(ending 4242\)/);
assert.match(panel, /an email address \(j…@example\.com\)/);
assert.ok(!panel.includes('jane.doe'), 'panel shows the full email');
assert.match(panel, /Demo mode: a simulator on r0's server answers and could read it/); // honest in demo mode
await p.screenshot({ path: `${out}/23-guard-desktop.png` });
// typing dismisses it
await p.locator('textarea').press('End'); await p.keyboard.type(' ');
assert.equal(await p.locator('.guard').count(), 0);
await p.keyboard.press('Control+Enter');
await p.getByText('Check before sending').waitFor();
await p.getByRole('button', { name: 'Remove from message' }).click();
assert.equal(await p.locator('textarea').inputValue(), 'Please charge my card [card number removed] and mail the receipt to [email removed] ');
await p.keyboard.press('Control+Enter');
await answered(p, 1);
assert.match(await p.locator('.msg.user').last().innerText(), /\[card number removed\]/);
r.redact = 'ok';
// personal data: IBAN, phone, wallet, SSN, public IP (checksums verified on the device)
await p.locator('textarea').fill('Wire it to GB82 WEST 1234 5698 7654 32, call +44 20 7946 0958, SSN 123-45-6789, wallet 0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed, server 8.8.4.4');
before = sent.length;
await p.keyboard.press('Control+Enter');
await p.getByText('Check before sending').waitFor();
await p.waitForTimeout(300);
assert.equal(sent.length, before);
const pd = await p.locator('.guard').innerText();
for (const re of [/a bank account number \(IBAN\) \(GB… ending 5432\)/, /a phone number \(ending 58\)/, /a US Social Security number \(ending 6789\)/, /a crypto wallet address \(0x5aAe…eAed\)/, /a public IP address \(8\.8\.…\)/]) assert.match(pd, re);
await p.screenshot({ path: `${out}/69-guard-personal-data.png` });
await p.getByRole('button', { name: 'Remove from message' }).click();
assert.equal(await p.locator('textarea').inputValue(), 'Wire it to [IBAN removed], call [phone number removed], SSN [SSN removed], wallet [wallet address removed], server [IP address removed]');
await p.locator('textarea').fill('');
r.personal = 'ok';
// Edit selects the first finding
await p.locator('textarea').fill(`my words are ${SEED}`);
await p.keyboard.press('Control+Enter');
await p.getByText('a wallet recovery phrase (24 words)').waitFor();
await p.getByRole('button', { name: 'Edit', exact: true }).click();
const sel = await p.locator('textarea').evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
assert.equal(sel, SEED);
// Send anyway sends unchanged
await p.keyboard.press('Control+Enter');
before = sent.length;
await p.getByRole('button', { name: 'Send anyway' }).click();
await answered(p, 2);
assert.ok(sent.length > before);
assert.match(await p.locator('.msg.user').last().innerText(), /legal winner thank/);
r.sendAnyway = 'ok';
// U-guardgap: a phrase as JSON, after letters that grow when lowercased, and a password in a link
await p.locator('textarea').fill(`İİİİ ${JSON.stringify(SEED.split(' '))} and postgres://admin:hunter2pass@db.example.com/x`);
before = sent.length;
await p.keyboard.press('Control+Enter');
await p.getByText('a wallet recovery phrase (24 words)').waitFor();
await p.getByText('a password or secret (in a link)').waitFor();
assert.equal(sent.length, before);
await p.getByRole('button', { name: 'Remove from message' }).click();
assert.equal(await p.locator('textarea').inputValue(), 'İİİİ ["[recovery phrase removed]"] and [password removed]/x');
await p.locator('textarea').fill('');
r.layouts = 'ok';
// document with a private key
await p.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('deploy notes\nPRIVATE_KEY=0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318\n') });
await p.locator('.doc-chip').waitFor();
await p.locator('textarea').fill('summarise this');
await p.keyboard.press('Control+Enter');
await p.getByText('The attached document looks like it contains:').waitFor();
assert.equal(await p.getByRole('button', { name: 'Remove from message' }).count(), 0);
await p.screenshot({ path: `${out}/24-guard-document-desktop.png` });
await p.getByRole('button', { name: 'Remove document' }).first().click();
assert.equal(await p.locator('.doc-chip').count(), 0);
assert.equal(await p.locator('.guard').count(), 0);
r.document = 'ok';
// settings toggle off: no warning
await settingsPage(p, 'Warn about personal data'); // APP-look: Settings > Warn about personal data (its page has today's box)
const box = p.getByLabel(/Warn before sending keys/);
assert.equal(await box.isChecked(), true);
await p.screenshot({ path: `${out}/25-guard-settings-desktop.png` });
await box.uncheck();
await p.keyboard.press('Escape');
await p.locator('textarea').fill('mail bob@example.org');
await p.keyboard.press('Control+Enter');
await answered(p, 3);
assert.equal(await p.locator('.guard').count(), 0);
r.toggleOff = 'ok';

// mobile layout
const m = await open({ width: 360, height: 640 }, true);
await m.locator('textarea').fill('card 5555-5555-5555-4444, key sk-proj-abcdefghijklmnopqrstuvwxyz012345, me@example.com');
await m.keyboard.press('Control+Enter');
await m.getByText('Check before sending').waitFor();
assert.equal(await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'mobile overflow');
for (const name of ['Remove from message', 'Edit', 'Send anyway']) {
  const bb = await m.getByRole('button', { name, exact: true }).boundingBox();
  assert.ok(bb && bb.height >= 44, `${name} touch target ${bb?.height}`);
}
await m.screenshot({ path: `${out}/26-guard-mobile.png` });
r.mobile = 'ok';

console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
