// Item 32: an answer's raw attestation evidence is kept in the vault, can be downloaded from the answer's checks,
// and the verify page redoes the check from the file. Incognito answers keep none. U-evgone: deleting the chat deletes
// the evidence only it pointed at (after a reload: this tab keeps what it used in the last 10 minutes).
// usage: node tests/browser/evidence.mjs <app url> <out dir>
import { showChecks } from './_look.mjs';
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('textarea').fill('Short test for evidence');
await p.locator('.send').click();
await p.locator('.msg.assistant .receipt-act').first().waitFor({ timeout: 40000 }); // APP-look: the answer's Receipt
await showChecks(p); // APP-look: More > Show checks
await p.getByText('Download attestation evidence').waitFor({ timeout: 10000 });
await p.locator('.evidence').scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/evidence-panel.png`, fullPage: false });
const dl = p.waitForEvent('download');
await p.getByText('Download attestation evidence').click();
const file = await (await dl).path();
const ev = JSON.parse(fs.readFileSync(file, 'utf8'));
if (ev.kind !== 'r0-attestation-evidence' || !/^[0-9a-f]{64}$/.test(ev.nonce)) fail('bad evidence file');
if (JSON.stringify(ev).includes('Short test for evidence')) fail('evidence contains chat text');
await p.goto(url + '#/verify');
await p.locator('.page-rows').getByRole('button', { name: 'Paste it instead' }).click(); // APP-rest: the paste box is behind a row
await p.locator('textarea.paste').fill(JSON.stringify(ev));
await p.locator('textarea.paste').dispatchEvent('change');
await p.getByText(/Evidence checks out|Evidence failed/).waitFor({ timeout: 30000 });
const t = await p.locator('.evidence-result').innerText();
if (!/Evidence checks out/.test(t)) fail('replay failed: ' + t);
await p.locator('.evidence-result').scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/evidence-verify.png`, fullPage: true });
// a changed file fails
const bad = { ...ev, nonce: 'ab'.repeat(32) };
await p.locator('.page-rows').getByRole('button', { name: 'Paste it instead' }).click(); // a check closes the sheet: open it again
await p.locator('textarea.paste').fill(JSON.stringify(bad));
await p.locator('textarea.paste').dispatchEvent('change');
await p.getByText('Evidence failed a check').waitFor({ timeout: 30000 });
// U-evgone: delete the chat from a fresh load, then the status page says nothing is kept
p.on('dialog', (d) => d.accept());
const keptLine = async () => {
  await p.evaluate(() => { location.hash = '#/status/earlier'; }); // APP-rest: Your earlier answers is a row of Status
  await p.getByText(/This device keeps the attestation evidence/).first().waitFor({ timeout: 30000 });
  await p.waitForTimeout(500);
  const t = await p.locator('.pastchecks').innerText();
  await p.evaluate(() => { location.hash = ''; });
  return t.replace(/\s+/g, ' ').slice(0, 200) + (/No evidence kept yet/.test(t) ? ' / none' : ' / some');
};
await p.goto(url); await p.reload(); // a fresh tab: evidence this tab used in the last 10 minutes is kept on purpose
await p.locator('.msg.assistant').first().waitFor({ timeout: 30000 });
const before = await keptLine();
if (!/latest check/.test(before) || /none$/.test(before)) fail('evidence not kept before the delete: ' + before);
await p.getByRole('button', { name: 'Menu', exact: true }).click();
const row = p.locator('.hrow').filter({ hasText: /Short test for evidence/ }).first();
await row.waitFor({ timeout: 20000 });
await row.getByRole('button', { name: /^Options for / }).click();
await p.getByRole('menuitem', { name: 'Delete' }).click();
await row.waitFor({ state: 'detached', timeout: 5000 });
const after = await keptLine();
if (!/none$/.test(after)) fail('evidence still kept after the chat was deleted: ' + after);
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, deleteChat: 'evidence gone', format: ev.format, model: ev.model, bytes: JSON.stringify(ev).length }));
await b.close();
