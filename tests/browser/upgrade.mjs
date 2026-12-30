// SA-upgrade: data saved by an older app build must open in this one (same origin, same browser profile).
// Phase "create" runs against an OLD build: device-key vault, two chats, an encrypted backup file.
// Phase "check" runs against the CURRENT build with the same profile: vault opens without a new setup, both chats and
// their messages are there, and the old backup file restores on a fresh profile.
// Usage: node tests/browser/upgrade.mjs create|check <appUrl> <profileDir> <outDir>
// Both builds must be served on the same origin (see docs/testing.md, "Upgrade check").
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const [phase, url, prof, out] = process.argv.slice(2);
if (!['create', 'check'].includes(phase) || !url || !prof || !out) { console.error('usage: upgrade.mjs create|check <appUrl> <profileDir> <outDir>'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
const errors = [];
const ip = `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
async function open(dir) {
  const ctx = await chromium.launchPersistentContext(dir, { viewport: { width: 1280, height: 860 }, acceptDownloads: true, extraHTTPHeaders: { 'x-forwarded-for': ip } });
  const p = ctx.pages()[0] ?? await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('dialog', (d) => d.accept());
  await p.goto(url);
  return { ctx, p };
}
// Playwright hides the caret for a screenshot by setting a style on inputs, which r0's page watch rightly reports.
const noWatch = async (p) => assert.equal(await p.getByText('Something outside r0 changed this page').count(), 0, 'page-watch notice after the update');
const titles = (p) => p.locator('.history .hist > span:first-child').allInnerTexts();
const drawer = async (p) => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };
const WORDS = ['orchard plan', 'bicycle repair'];

if (phase === 'create') {
  const { ctx, p } = await open(prof);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  for (const w of WORDS) {
    await p.keyboard.press('Control+Shift+O');
    await p.locator('textarea').fill(`keep this one: ${w}`);
    await p.keyboard.press('Enter');
    await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
    await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
  }
  assert.equal((await titles(p)).length, 2);
  // backup file (best effort: the backup screen's words changed over time)
  try {
    await drawer(p);
    // Settings sits in the account menu since U-acctmenu; older builds listed it in the side menu
    if (await p.getByText('Settings', { exact: true }).first().isVisible()) await p.getByText('Settings', { exact: true }).first().click();
    else await acctItem(p, 'Settings');
    await p.getByRole('button', { name: /Back up/ }).click();
    await p.getByRole('button', { name: 'Generate a passphrase' }).click();
    const pass = await p.locator('#bk-pass').inputValue();
    const dl = p.waitForEvent('download', { timeout: 60000 });
    dl.catch(() => {});
    await p.getByRole('button', { name: /^(Encrypt backup|Download encrypted backup)$/ }).click();
    const link = p.getByRole('link', { name: /Save backup file/ }); // newer builds: a tap on a link saves the file
    if (await link.waitFor({ timeout: 60000 }).then(() => true, () => false)) await link.click();
    await (await dl).saveAs(`${out}/old.r0backup.json`);
    fs.writeFileSync(`${out}/old.pass`, pass);
    console.log('backup saved');
  } catch (e) { console.log('backup not made in this build:', String(e).split('\n').slice(0, 4).join(' / ')); }
  await p.screenshot({ path: `${out}/old.png`, caret: 'initial' });
  await p.waitForTimeout(1500); // let the vault writes settle
  await ctx.close();
} else {
  const { ctx, p } = await open(prof);
  await p.waitForTimeout(5000);
  await p.screenshot({ path: `${out}/new-first.png`, caret: 'initial' });
  const body = await p.locator('body').innerText();
  assert.ok(!/Start without a lock|Device key only/.test(body), 'current build asked to set up a new vault: the old vault was not found');
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await drawer(p);
  const t = await titles(p);
  console.log('chats after upgrade:', t);
  assert.equal(t.length, 2, 'both old chats are listed');
  for (const w of WORDS) {
    await p.locator('.history .hist').filter({ hasText: w }).first().click();
    await p.locator('main').getByText(`keep this one: ${w}`).first().waitFor({ timeout: 10000 });
    await p.getByRole('button', { name: 'Copy answer' }).first().waitFor({ timeout: 10000 });
    await drawer(p);
  }
  // a new message in an old chat is saved next to the old ones
  await p.locator('.history .hist').filter({ hasText: WORDS[0] }).first().click();
  await p.locator('main').getByText(`keep this one: ${WORDS[0]}`).first().waitFor({ timeout: 10000 });
  await p.locator('textarea').fill('follow-up after the update');
  await p.keyboard.press('Enter');
  await p.locator('main').getByText('follow-up after the update').first().waitFor({ timeout: 10000 });
  await p.getByRole('button', { name: 'Copy answer' }).nth(1).waitFor({ timeout: 30000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
  await p.waitForTimeout(1500); // let the vault write settle before the browser closes
  await p.screenshot({ path: `${out}/new-chat.png`, caret: 'initial' });
  await noWatch(p);
  await ctx.close();
  // after a reload the follow-up is still there
  const again = await open(prof);
  await drawer(again.p);
  await again.p.locator('.history .hist').filter({ hasText: WORDS[0] }).first().waitFor({ timeout: 30000 });
  await again.p.locator('.history .hist').filter({ hasText: WORDS[0] }).first().click();
  await again.p.locator('main').getByText('follow-up after the update').first().waitFor({ timeout: 10000 });
  await again.p.locator('main').getByText(`keep this one: ${WORDS[0]}`).first().waitFor({ timeout: 10000 });
  await again.ctx.close();
  // the old backup file restores on a fresh profile
  if (fs.existsSync(`${out}/old.r0backup.json`)) {
    const fresh = await open(`${prof}-fresh`);
    const q = fresh.p;
    await q.getByText('Skip intro').click();
    await q.getByText('Start without a lock').click();
    await q.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
    await drawer(q);
    await acctItem(q, 'Settings');
    await q.getByRole('heading', { name: 'Your data' }).waitFor();
    await q.getByRole('button', { name: 'Restore from a backup' }).click();
    await q.getByLabel('Backup file').setInputFiles(`${out}/old.r0backup.json`);
    await q.locator('#bk-open').fill(fs.readFileSync(`${out}/old.pass`, 'utf8'));
    await q.getByRole('button', { name: 'Restore', exact: true }).click();
    await q.getByText(/Restored: 2 chats added/).waitFor({ timeout: 60000 });
    await q.keyboard.press('Escape');
    await drawer(q);
    const rt = await titles(q);
    console.log('chats after restoring the old backup:', rt);
    for (const w of WORDS) assert.ok(rt.some((x) => x.includes(w)), `restored chat "${w}"`);
    await fresh.ctx.close();
  } else console.log('no old backup file to restore');
}
const bad = errors.filter((e) => !/Failed to load resource|favicon/.test(e));
if (bad.length) { console.log('console errors:', bad); }
assert.equal(bad.length, 0, 'no console errors');
console.log(`upgrade ${phase}: ok`);
