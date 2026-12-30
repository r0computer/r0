// Item 115: copying an answer says the clipboard is outside r0's protection; with the opt-in setting, the copied
// answer is cleared after one minute when the tab kept focus, and left alone when the user copied something else
// in the page since. usage: node tests/browser/clip.mjs <app url> <out dir> [case 1-4]
// Each case waits a real minute; without a case number the four run at the same time, each in its own browser.
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const only = Number(process.argv[4]) || 0;
if (!only) {
  const codes = await Promise.all([1, 2, 3, 4].map((n) => new Promise((ok) => spawn(process.execPath, [process.argv[1], url, `${out}/case${n}`, String(n)], { stdio: 'inherit' }).on('exit', (c) => ok(c ?? 1)))));
  if (codes.some(Boolean)) { console.log('FAIL cases', codes.map((c, i) => (c ? i + 1 : 0)).filter(Boolean)); process.exit(1); }
  console.log(JSON.stringify({ ok: true, cleared: true, keptUserCopy: true, keptContextMenu: true, keptOutsideWrite: true }));
  process.exit(0);
}
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
const clip = () => p.evaluate(() => navigator.clipboard.readText());
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('textarea').fill('Say something short');
await p.locator('.send').click();
const copyBtn = p.locator('.msg.assistant').first().getByRole('button', { name: 'Copy answer' });
await copyBtn.waitFor({ timeout: 40000 });
await p.locator('.send:not(.stop)').waitFor();
// setting off: note, no clearing
await copyBtn.click();
await p.getByText(/Answer copied\. The clipboard is outside r0's protection/).first().waitFor({ timeout: 5000 });
const answer = await clip();
if (!answer) fail('nothing copied');
await p.screenshot({ path: `${out}/clip-note-desktop.png` });
// turn it on in Settings
await settingsPage(p, 'Clear the clipboard after a minute'); // APP-look: Settings > Clear the clipboard after a minute (the name opens the page with the checkbox)
const box = p.getByLabel(/Clear copied answers and code from the clipboard after one minute/);
await box.waitFor({ timeout: 10000 });
if (await box.isChecked()) fail('on by default');
await box.check();
await box.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/clip-setting-desktop.png` });
await p.keyboard.press('Escape');
await copyBtn.waitFor({ timeout: 10000 });
if (only === 1) {
// case 1: tab keeps focus -> cleared after a minute
await copyBtn.click();
await p.getByText(/r0 will try to clear it in one minute/).first().waitFor({ timeout: 5000 });
await p.waitForTimeout(30000);
if ((await clip()) !== answer) fail('cleared too early');
await p.waitForTimeout(32000);
const after = await clip();
if (after !== '') fail('not cleared: ' + after.slice(0, 40));
}
if (only === 2) {
// case 2: the user copies something in the page -> left alone
await copyBtn.click();
await p.waitForTimeout(500);
await p.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.msg.user') ?? document.body); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
await p.keyboard.press('Control+C');
await p.waitForTimeout(500);
const mine = await clip();
if (mine === answer || !mine) fail('page copy did not happen');
await p.waitForTimeout(62000);
if ((await clip()) !== mine) fail('clobbered a copy the user made');
}
if (only === 3) {
// case 3 (review 116): a right-click in the page (Copy link address etc. fire no copy event) -> left alone
await copyBtn.click();
await p.waitForTimeout(300);
await p.locator('.msg.assistant').first().click({ button: 'right' });
await p.keyboard.press('Escape');
await p.evaluate(() => navigator.clipboard.writeText('link copied from the context menu'));
await p.waitForTimeout(62000);
if ((await clip()) !== 'link copied from the context menu') fail('clobbered a context-menu copy');
}
if (only === 4) {
// case 4: with read access, an outside write while the tab keeps focus (clipboard sync) is left alone
await copyBtn.click();
await p.waitForTimeout(300);
await p.evaluate(() => navigator.clipboard.writeText('synced from another device'));
await p.waitForTimeout(62000);
if ((await clip()) !== 'synced from another device') fail('clobbered an outside write');
}
if (errors.length) fail('page errors');
console.log(`case ${only} ok`);
await b.close();
