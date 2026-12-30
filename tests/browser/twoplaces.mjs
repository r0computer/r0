// E2E (demo stack): the same chat in two places. U-twotabs (two tabs of one browser) and U-syncfork (two devices that
// continued a chat before they synced): no message may be lost.
// Usage: node tests/browser/twoplaces.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
// APP-look: Sync is a row of Settings ("Sync between devices"); its page holds today's sync controls
const syncPage = (p) => settingsPage(p, 'Sync between devices');
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-twoplaces';
const only = process.argv[4]; // tabs | sync
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const watch = (p) => { p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); p.on('pageerror', (e) => errors.push(String(e))); p.on('dialog', (d) => d.accept()); return p; };
const ready = (p) => p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
async function device() {
  const ctx = await b.newContext({ viewport: { width: 1100, height: 760 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  ctx.setDefaultTimeout(8000);
  const p = watch(await ctx.newPage());
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await ready(p);
  return { ctx, p };
}
const users = (p) => p.locator('.user-text').allTextContents();
const hist = (p) => p.locator('.hrow .hist > span:first-child').allTextContents();
const idle = (p) => p.locator('.send:not(.stop)').waitFor({ timeout: 40000 });
async function ask(p, t) {
  const n = (await users(p)).length;
  await p.locator('.composer textarea').fill(t); await p.locator('.send').click();
  await p.waitForFunction((k) => document.querySelectorAll('.user-text').length > k, n, { timeout: 15000 });
  await p.waitForTimeout(200); await idle(p); await p.waitForTimeout(300);
}
const openChat = async (p, title) => { await p.locator('.hrow .hist').filter({ hasText: title }).first().click(); await p.locator('.user-text').first().waitFor(); };

async function tabs() {
  const A = await device();
  await ask(A.p, 'tab one asks first');
  const B = watch(await A.ctx.newPage());
  await B.goto(url); await ready(B);
  await openChat(B, 'tab one asks first');
  await ask(A.p, 'tab one asks second');
  // the older copy in tab two must not replace the newer one
  await B.locator('.composer textarea').fill('tab two asks'); await B.locator('.send').click();
  await B.waitForTimeout(1500);
  if ((await B.locator('.composer textarea').inputValue()) === 'tab two asks') { // held: the newer copy is shown first
    assert.deepEqual(await users(B), ['tab one asks first', 'tab one asks second'], 'tab two shows the newer copy');
    await B.screenshot({ path: `${out}/01-continued-elsewhere.png`, caret: 'initial' });
    await B.locator('.send').click();
  }
  await B.waitForTimeout(300); await idle(B); await B.waitForTimeout(400);
  await B.reload(); await ready(B); await openChat(B, 'tab one asks first');
  assert.deepEqual(await users(B), ['tab one asks first', 'tab one asks second', 'tab two asks'], 'a message was lost');
  // while one tab is answering, the other does not write into the same chat
  await openChat(A.p, 'tab one asks first');
  await A.p.reload(); await ready(A.p); await openChat(A.p, 'tab one asks first');
  await A.p.locator('.composer textarea').fill('AAA show formatting please'); await A.p.locator('.send').click(); await A.p.locator('.send.stop').waitFor();
  await B.locator('.composer textarea').fill('at the same time'); await B.locator('.send').click();
  await idle(A.p); await A.p.waitForTimeout(500);
  if ((await B.locator('.composer textarea').inputValue()) === 'at the same time') { await B.locator('.send').click(); await B.waitForTimeout(500); }
  if ((await B.locator('.composer textarea').inputValue()) === 'at the same time') await B.locator('.send').click();
  await B.waitForTimeout(500); await idle(B); await B.waitForTimeout(400);
  await B.reload(); await ready(B); await openChat(B, 'tab one asks first');
  assert.deepEqual(await users(B), ['tab one asks first', 'tab one asks second', 'tab two asks', 'AAA show formatting please', 'at the same time'], 'a message sent during an answer in another tab was lost');
  // Regenerate from an old copy keeps the newer messages too
  await A.ctx.close();
}

async function syncNow(p) {
  await syncPage(p); await p.getByRole('heading', { name: 'Sync between your devices' }).waitFor();
  await p.getByRole('button', { name: 'Sync now' }).click(); await p.waitForTimeout(300);
  await p.getByRole('button', { name: 'Sync now' }).waitFor({ timeout: 30000 });
  await p.keyboard.press('Escape');
}
async function syncFork() {
  const A = await device();
  await ask(A.p, 'shared plan for the garden');
  await syncPage(A.p);
  await A.p.getByRole('button', { name: 'Turn on sync' }).click();
  await A.p.locator('text=/r0sync-/').first().waitFor({ timeout: 20000 });
  const code = (await A.p.locator('text=/r0sync-/').first().innerText()).match(/r0sync-[a-z2-7-]+/)[0];
  await A.p.keyboard.press('Escape');
  await syncNow(A.p);
  const B = await device();
  await syncPage(B.p);
  await B.p.getByRole('button', { name: 'I have a code from another device' }).click();
  await B.p.locator('#sync-code').fill(code);
  await B.p.getByRole('button', { name: 'Join and sync' }).click();
  await B.p.getByRole('button', { name: 'Sync now' }).waitFor({ timeout: 20000 });
  await B.p.keyboard.press('Escape');
  await openChat(B.p, 'shared plan');
  // both continue before either has synced again (a round starts 4 s after a change)
  await Promise.all([ask(A.p, 'question from the laptop'), ask(B.p, 'question from the phone')]);
  for (const p of [A.p, B.p, A.p, B.p]) await syncNow(p);
  const seen = async (p) => { const all = []; for (let i = 0, n = (await hist(p)).length; i < n; i++) { await p.locator('.hrow .hist').nth(i).click(); await p.waitForTimeout(300); all.push(await users(p)); } return all; };
  const a = await seen(A.p), bb = await seen(B.p);
  await A.p.screenshot({ path: `${out}/02-sync-fork.png`, caret: 'initial' });
  for (const [n, s] of [['A', a], ['B', bb]]) for (const q of ['question from the laptop', 'question from the phone']) assert.ok(s.flat().includes(q), `${n} lost "${q}": ${JSON.stringify(s)}`);
  assert.equal(a.length, 2, 'one extra chat, not more'); assert.deepEqual(a.map(String).sort(), bb.map(String).sort(), 'both devices hold the same chats');
  await A.ctx.close(); await B.ctx.close();
}
let bad = 0;
for (const [n, f] of [['tabs', tabs], ['sync', syncFork]]) { if (only && only !== n) continue; try { await f(); console.log('ok', n); } catch (e) { bad++; console.log('FAIL', n, String(e.message).slice(0, 700)); } }
const real = errors.filter((e) => !/favicon|ERR_|Failed to load resource/.test(e));
if (real.length) { bad++; console.log('console errors', real.slice(0, 5)); }
await b.close();
process.exit(bad ? 1 : 0);
