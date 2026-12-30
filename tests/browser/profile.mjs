// APP-look profile check: a browser profile made with today's live app (main) opens in the new build with everything in
// it, and the way back (new build, then the old one again) keeps everything too.
// One node process, so one browser profile and one virtual passkey live through both builds:
//   1. OLD build: intro, a passkey lock, the free credits, two chats, a folder holding one of them, two settings
//      (Spell check on, Contrast Stronger), a wallet on this device, sync on and one sync.
//   2. NEW build on the same origin (gateway data kept): unlock with the passkey; every item is there and shown in the
//      new screens; sync now works; a new message in an old chat.
//   3. OLD build again (the way back): unlock; the same items plus the message sent on the new build.
// No page errors and no page-watch notice at any step; a screenshot per step in <outDir>.
// Usage: node tests/browser/profile.mjs <oldWorktree> <newWorktree> <outDir>
//   (each worktree with node_modules linked; ports 14179/18799, see docs/testing.md "Profile check")
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { acctItem, accountPage, settingsPage } from './_acct.mjs';

const [OLD, NEW, out] = process.argv.slice(2);
if (!OLD || !NEW || !out) { console.error('usage: profile.mjs <oldWorktree> <newWorktree> <outDir>'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
fs.rmSync(`${out}/fail.png`, { force: true });
const PV = 14179, GW = 18799, url = `http://localhost:${PV}/`, DATA = `/tmp/r0t-data-${PV}`;
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);
let running = '';
const busy = (port) => { try { execFileSync('bash', ['-c', `exec 3<>/dev/tcp/127.0.0.1/${port}`], { stdio: 'ignore', timeout: 5000 }); return true; } catch { return false; } };
function stack(dir, cmd, keep) {
  execFileSync('bash', ['scripts/demo-stack.sh', cmd], { cwd: dir, timeout: 300000, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, R0_PV_PORT: String(PV), R0_GW_PORT: String(GW), ...(keep ? { R0_KEEP_DATA: '1' } : {}) } });
  running = cmd === 'start' ? dir : '';
  if (cmd === 'stop') { // the servers take a moment to let go of the ports; the next start refuses busy ports
    for (let i = 0; i < 60 && [PV, GW].some(busy); i++) execFileSync('sleep', ['0.5']);
    assert.ok(![PV, GW].some(busy), 'ports still in use after stop');
  }
  log(`stack ${cmd}: ${dir}${keep ? ' (data kept)' : ''}`);
}

const WORDS = ['orchard plan', 'bicycle repair'];
const ASK = (w) => `keep this one: ${w}`;
const FOLDER = 'Garden folder';
const FOLLOW = 'follow-up on the new build';
const rec = {};
const errors = [];
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-profile-'));
let ctx;

// ---- shared helpers (same markup in both builds) ----
const drawer = async (p) => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };
const titles = async (p) => { await drawer(p); return (await p.locator('.history .hist > span:first-child').allInnerTexts()).map((x) => x.trim()); };
const credits = (p) => p.locator('.acct-row').getAttribute('data-credits').then(Number);
const noWatch = async (p, step) => assert.equal(await p.getByText('Something outside r0 changed this page').count(), 0, `${step}: page-watch notice`);
const shot = (p, n) => p.screenshot({ path: `${out}/${n}.png`, caret: 'initial' });
const settle = (p) => p.waitForTimeout(1500); // let the vault writes finish
const isNew = (p) => p.locator('.acct-credits').count().then((n) => n > 0); // the credits button at the foot is new
async function answerDone(p, n) {
  await p.waitForFunction((n) => document.querySelectorAll('button[aria-label="Copy answer"]').length >= n, n, { timeout: 40000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
}
async function unlock(p) {
  await p.goto(url);
  const btn = p.getByRole('button', { name: 'Unlock', exact: true });
  await btn.waitFor({ timeout: 60000 });
  const body = await p.locator('body').innerText();
  assert.ok(!/Use a passkey|Device key only|Start without a lock/.test(body), 'asked to set up a new lock: the old vault was not found');
  await btn.click();
  await p.locator('textarea').first().waitFor({ timeout: 30000 });
}
async function openChat(p, w) {
  await drawer(p);
  await p.locator('.history .hist').filter({ hasText: ASK(w) }).first().click();
  await p.locator('main').getByText(ASK(w)).first().waitFor({ timeout: 10000 });
}
// both chats with their question and answer; the follow-up too when asked
async function checkChats(p, step, follow) {
  const t = await titles(p);
  for (const w of WORDS) assert.ok(t.some((x) => x.includes(w)), `${step}: chat "${w}" listed (${t.join(' | ')})`);
  assert.equal(t.length, 2, `${step}: exactly the two chats`);
  for (const w of WORDS) {
    await openChat(p, w);
    await p.getByRole('button', { name: 'Copy answer' }).first().waitFor({ timeout: 10000 });
    const n = await p.locator('main .msg.assistant').count();
    assert.equal(n, follow && w === WORDS[0] ? 2 : 1, `${step}: answers in "${w}"`);
    if (follow && w === WORDS[0]) await p.locator('main').getByText(FOLLOW).first().waitFor({ timeout: 10000 });
  }
}
async function checkFolder(p, step) {
  await drawer(p);
  const sec = p.locator('.hsec').filter({ has: p.locator('.hsec-name', { hasText: FOLDER }) });
  await sec.first().waitFor({ timeout: 10000 });
  assert.equal(await sec.count(), 1, `${step}: one folder "${FOLDER}"`);
  if ((await sec.locator('.hsec-toggle').getAttribute('aria-expanded')) === 'false') await sec.locator('.hsec-toggle').click();
  await sec.locator('.hist').filter({ hasText: ASK(WORDS[1]) }).first().waitFor({ timeout: 10000 });
  const inside = (await sec.locator('.hist > span:first-child').allInnerTexts()).map((x) => x.trim());
  assert.deepEqual(inside, [ASK(WORDS[1])], `${step}: the folder holds the moved chat only`);
}
// the device settings, by their effect on the page (both builds apply them the same way)
async function checkEffects(p, step) {
  assert.equal(await p.locator('textarea').first().getAttribute('spellcheck'), 'true', `${step}: spell check on in the message box`);
  const line = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--line').trim());
  assert.equal(line, '#6b6b6b', `${step}: Stronger contrast applied`);
}

// ---- OLD build (selectors of main) ----
async function oldAcct(p, name) {
  await drawer(p);
  if (!(await p.locator('.acct-menu').count())) await p.locator('.acct-row').click();
  await p.locator('.acct-menu').getByRole('menuitem', { name, exact: true }).first().click();
}
async function oldSettings(p) { await oldAcct(p, 'Settings'); await p.getByRole('heading', { name: 'Sync between your devices' }).waitFor(); }
async function oldSyncNow(p) {
  await oldSettings(p);
  await p.getByText(/^Sync is on/).waitFor();
  await p.getByRole('button', { name: 'Sync now' }).click();
  await p.getByRole('button', { name: 'Sync now' }).waitFor({ timeout: 30000 });
  await p.getByText(/^Sync is on; last sync/).waitFor({ timeout: 30000 });
  assert.equal(await p.getByText(/Last attempt failed/).count(), 0, 'old build: sync failed');
}
async function oldAccountChecks(p, step) {
  await oldAcct(p, 'Account');
  await p.getByRole('heading', { name: 'Wallet', exact: true }).waitFor();
  await p.getByText('Locked with a passkey').first().waitFor({ timeout: 10000 });
  await p.locator('.wallet-card').waitFor({ timeout: 10000 });
  assert.equal((await p.locator('.wallet-card .mono').first().innerText()).trim(), rec.wallet, `${step}: wallet address`);
  await shot(p, `${step}-account`);
  await p.keyboard.press('Escape');
}
async function oldSettingsChecks(p, step) {
  await oldSettings(p);
  assert.ok(await p.getByLabel(/Let the browser check spelling/).isChecked(), `${step}: Spell check box`);
  assert.match(await p.getByRole('button', { name: /^Contrast/ }).innerText(), /Stronger/, `${step}: Contrast choice`);
  await p.keyboard.press('Escape');
}

async function stepOld(p) {
  await p.goto(url);
  await p.getByText('Skip intro').click();
  const pk = p.getByRole('button', { name: /Use a passkey/ });
  await pk.waitFor({ timeout: 30000 });
  await pk.click();
  await p.locator('textarea').first().waitFor({ timeout: 30000 });
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).first().waitFor({ timeout: 30000 });
  // the free credits arrive by themselves
  await p.waitForFunction(() => Number(document.querySelector('.acct-row')?.getAttribute('data-credits')) > 0, null, { timeout: 60000 });
  rec.freeCredits = await credits(p);
  for (const [i, w] of WORDS.entries()) {
    if (i) await p.keyboard.press('Control+Shift+O');
    await p.locator('textarea').fill(ASK(w));
    await p.keyboard.press('Enter');
    await answerDone(p, 1);
  }
  assert.equal((await titles(p)).length, 2);
  // folder, then move the second chat into it
  await drawer(p);
  await p.getByRole('button', { name: 'New folder' }).click();
  await p.getByLabel('New folder name').fill(FOLDER);
  await p.keyboard.press('Enter');
  await p.locator('.hsec-name', { hasText: FOLDER }).waitFor();
  const row = p.locator('.hrow').filter({ hasText: ASK(WORDS[1]) }).first();
  await row.hover();
  await row.getByRole('button', { name: `Options for ${ASK(WORDS[1])}` }).click();
  await p.getByRole('menuitem', { name: 'Move to folder' }).click();
  await p.getByRole('menuitemradio', { name: FOLDER }).click();
  await checkFolder(p, 'old');
  // two settings
  await oldSettings(p);
  await p.getByLabel(/Let the browser check spelling/).check();
  await p.getByRole('button', { name: /^Contrast/ }).click();
  await p.getByRole('option', { name: 'Stronger' }).click();
  // sync on, one round
  await p.getByRole('button', { name: 'Turn on sync' }).click();
  await p.getByText(/^Sync is on; last sync/).waitFor({ timeout: 30000 });
  await p.keyboard.press('Escape');
  await oldSyncNow(p);
  await shot(p, '1-old-settings');
  await p.keyboard.press('Escape');
  rec.syncFiles = fs.readdirSync(path.join(DATA, 'sync')).filter((f) => f.endsWith('.json'));
  assert.equal(rec.syncFiles.length, 1, 'one sync mailbox on the gateway');
  // a wallet on this device
  await oldAcct(p, 'Account');
  await p.getByRole('heading', { name: 'Wallet', exact: true }).waitFor();
  await p.getByText('Locked with a passkey').first().waitFor({ timeout: 10000 });
  await p.getByRole('button', { name: 'Create a wallet' }).click();
  await p.locator('.wallet-card').waitFor();
  rec.wallet = (await p.locator('.wallet-card .mono').first().innerText()).trim();
  assert.match(rec.wallet, /^0x[0-9a-fA-F]{40}$/);
  const skip = p.getByRole('button', { name: 'Skip for now' });
  if (await skip.count()) await skip.click();
  await p.keyboard.press('Escape');
  await checkEffects(p, 'old');
  rec.credits = await credits(p);
  assert.ok(rec.credits > 0 && rec.credits < rec.freeCredits, `credits spent on the two answers (${rec.freeCredits} -> ${rec.credits})`);
  await noWatch(p, 'old');
  await drawer(p);
  await shot(p, '1-old');
  log('step 1 (old build) made:', JSON.stringify(rec));
}

// ---- NEW build (selectors of app-look) ----
async function newSyncDialog(p) {
  const d = await settingsPage(p, 'Sync between devices');
  await d.getByText(/^Sync is on/).waitFor({ timeout: 10000 });
  return d;
}
async function stepNew(p) {
  await unlock(p);
  assert.ok(await isNew(p), 'the new build is served');
  await shot(p, '2-new-unlocked');
  // balance at the foot of the menu and on the account row
  await drawer(p);
  assert.equal(await credits(p), rec.credits, 'new: balance kept');
  assert.equal((await p.locator('.acct-credits').innerText()).trim(), `${rec.credits} credits`, 'new: balance shown');
  await checkChats(p, 'new', false);
  await checkFolder(p, 'new');
  await checkEffects(p, 'new');
  // Account: lock and wallet
  let d = await accountPage(p, 'Lock');
  await d.getByText('Locked with a passkey').first().waitFor({ timeout: 10000 });
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  d = await accountPage(p, 'Wallet');
  await d.locator('.wallet-card').waitFor({ timeout: 10000 });
  assert.equal((await d.locator('.wallet-card .mono').first().innerText()).trim(), rec.wallet, 'new: wallet address');
  await shot(p, '2-new-wallet');
  // Settings: the rows show the two settings and sync
  for (let i = 0; i < 4 && await p.getByRole('dialog').count(); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(150); }
  await acctItem(p, 'Settings');
  d = p.getByRole('dialog').last();
  await d.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  assert.equal(await d.getByRole('switch', { name: 'Spell check' }).getAttribute('aria-checked'), 'true', 'new: Spell check row on');
  assert.match(await d.locator('.srow').filter({ hasText: /^\s*Contrast/ }).innerText(), /Stronger/, 'new: Contrast row says Stronger');
  await d.locator('.srow').filter({ hasText: /^\s*Sync between devices/ }).filter({ hasText: 'On' }).waitFor({ timeout: 10000 });
  await shot(p, '2-new-settings');
  // Contrast page keeps the choice
  await p.keyboard.press('Escape');
  d = await settingsPage(p, 'Contrast');
  assert.match(await d.getByRole('button', { name: /^Contrast/ }).innerText(), /Stronger/, 'new: Contrast page');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await noWatch(p, 'new');
  // a new message in an old chat, then a sync that sends it
  await openChat(p, WORDS[0]);
  const before = await credits(p);
  const file = path.join(DATA, 'sync', rec.syncFiles[0]);
  const mailBefore = fs.readFileSync(file, 'utf8');
  await p.locator('textarea').first().fill(FOLLOW);
  await p.keyboard.press('Enter');
  await p.locator('main').getByText(FOLLOW).first().waitFor({ timeout: 10000 });
  await answerDone(p, 2);
  await p.waitForFunction((b) => Number(document.querySelector('.acct-row')?.getAttribute('data-credits')) < b, before, { timeout: 30000 });
  rec.creditsAfterNew = await credits(p);
  await settle(p);
  d = await newSyncDialog(p);
  await d.getByRole('button', { name: 'Sync now' }).click();
  await d.getByRole('button', { name: 'Sync now' }).waitFor({ timeout: 30000 });
  await d.getByText(/^Sync is on; last sync/).waitFor({ timeout: 30000 });
  assert.equal(await d.getByText(/Last attempt failed/).count(), 0, 'new: sync failed');
  for (let i = 0; i < 20 && fs.readFileSync(file, 'utf8') === mailBefore; i++) await p.waitForTimeout(500);
  assert.notEqual(fs.readFileSync(file, 'utf8'), mailBefore, 'new: the sync sent the new message to the mailbox');
  await shot(p, '2-new-sync');
  for (let i = 0; i < 4 && await p.getByRole('dialog').count(); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(150); }
  await noWatch(p, 'new');
  await openChat(p, WORDS[0]);
  await shot(p, '2-new-chat');
  await settle(p);
  log('step 2 (new build): all items there; follow-up sent; credits', rec.creditsAfterNew);
}

async function stepBack(p) {
  await unlock(p);
  assert.ok(!(await isNew(p)), 'the old build is served again');
  await shot(p, '3-back-unlocked');
  await drawer(p);
  assert.equal(await credits(p), rec.creditsAfterNew, 'back: balance as left by the new build');
  await checkChats(p, 'back', true);
  await checkFolder(p, 'back');
  await checkEffects(p, 'back');
  await oldAccountChecks(p, '3-back');
  await oldSettingsChecks(p, 'back');
  await oldSyncNow(p);
  await shot(p, '3-back-sync');
  await p.keyboard.press('Escape');
  await noWatch(p, 'back');
  await openChat(p, WORDS[0]);
  await shot(p, '3-back-chat');
  log('step 3 (old build again): all items there, with the follow-up');
}

let ok = false;
try {
  stack(OLD, 'start', false);
  ctx = await chromium.launchPersistentContext(prof, { viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = ctx.pages()[0] ?? await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) errors.push('console: ' + m.text()); });
  p.on('dialog', (dl) => dl.accept());
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });

  await stepOld(p);
  await settle(p); await p.goto('about:blank');
  stack(OLD, 'stop'); stack(NEW, 'start', true);
  await stepNew(p);
  await p.goto('about:blank');
  stack(NEW, 'stop'); stack(OLD, 'start', true);
  await stepBack(p);
  assert.deepEqual(errors, [], 'no page errors');
  ok = true;
} catch (e) {
  if (ctx?.pages()[0]) await ctx.pages()[0].screenshot({ path: `${out}/fail.png`, caret: 'initial' }).catch(() => {});
  console.error(e); if (errors.length) console.error('page errors:', errors);
} finally {
  await ctx?.close().catch(() => {});
  if (running) stack(running, 'stop');
  fs.rmSync(prof, { recursive: true, force: true });
}
log(ok ? 'profile: ok' : 'profile: FAILED', `(${((Date.now() - t0) / 1000).toFixed(0)} s, screenshots in ${out})`);
process.exit(ok ? 0 : 1);
