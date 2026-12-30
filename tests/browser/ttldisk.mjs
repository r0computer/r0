// SA-ttldisk (demo stack, Chromium with a profile on disk): a disappearing chat whose timer ended, and a chat deleted by
// hand, must not open from the browser's files while the vault itself still exists. Chromium's IndexedDB (LevelDB)
// deletes by writing a marker, so the sealed record stays in its files until a later compaction, and the vault key
// (on this disk in "Start without a lock" mode, or given up when the user is made to unlock) still opens it. Each chat now
// has its own key in a small OPFS file that is deleted first; the vault record alone no longer opens.
//  1. A disappearing chat, an ordinary chat deleted by hand, and an ordinary chat kept: after the timer and the delete,
//     the disk scan (with every key and shred on disk) reads the kept chat but neither of the other two.
//  2. A browser that cannot write OPFS files (?noopfs): chats still work (sealed as before; docs say what stays).
// Usage: node tests/browser/ttldisk.mjs <appUrl> <outDir>
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { recover } from './_diskscan.mjs';
import { tool } from './_look.mjs';
// APP-look: the disappearing timer is behind the plus (Tools > Disappearing, a sub page with the four choices); the
// row shows the timer ("Off", "1 week"), and a chat with a timer shows a "Gone in 1 week" chip in the box.
const TTL_LABEL = { null: 'Off', '1h': '1 hour', '1d': '1 day', '1w': '1 week' };
async function closeTools(p) { const t = p.locator('.tools'); for (let i = 0; i < 3 && (await t.count()); i++) { await t.locator('button').first().focus().catch(() => {}); await p.keyboard.press('Escape'); await p.waitForTimeout(100); } await t.waitFor({ state: 'detached' }); }
async function setTtl(p, ttl) { await tool(p, 'Disappearing'); await p.locator('.tools [role=menuitemradio]').filter({ hasText: new RegExp(`^${TTL_LABEL[String(ttl)]}`) }).click(); await closeTools(p); }
const url = (process.argv[2] ?? 'http://127.0.0.1:14173/').replace(/\/?$/, '/');
const out = process.argv[3] ?? '/tmp/r0-ttldisk';
fs.mkdirSync(out, { recursive: true });
const errors = [];
const r = {};
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;

async function profile(name) {
  const dir = path.join(out, name);
  fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { viewport: { width: 1200, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  await ctx.addInitScript(() => { if (location.search.includes('noopfs')) delete FileSystemFileHandle.prototype.createWritable; });
  const p = ctx.pages()[0] ?? await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  p.on('dialog', (d) => d.accept());
  return { dir, ctx, p };
}
async function setup(p, u) {
  await p.goto(u);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free')), null, { timeout: 30000 });
}
async function chat(p, t) {
  await p.locator('textarea').fill(t);
  await p.keyboard.press('Enter');
  await p.getByRole('button', { name: 'Copy answer' }).last().waitFor({ timeout: 40000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 40000 });
  await p.waitForTimeout(1200);
}
const listed = (p, t) => p.locator('.hrow .hist').filter({ hasText: t }).count();
async function newChat(p) { await p.keyboard.press('Control+Shift+O'); await p.waitForFunction(() => !document.querySelector('.user-text'), null, { timeout: 5000 }); }
async function deleteByHand(p, t) {
  await p.getByRole('button', { name: new RegExp('Options for ' + t) }).first().click();
  await p.getByRole('menuitem', { name: 'Delete' }).click();
  await p.waitForFunction((x) => ![...document.querySelectorAll('.hrow .hist')].some((e) => e.textContent.includes(x)), t, { timeout: 5000 });
}
const opens = (scan, t) => scan.texts.some((x) => x.includes(t));

async function run(name, u, expectShred) {
  const { dir, ctx, p } = await profile(name);
  await p.clock.install();
  await setup(p, u);
  await chat(p, 'kept orchard ledger');
  await newChat(p);
  await chat(p, 'handdeleted quarry ledger');
  await newChat(p);
  await setTtl(p, '1h');
  await chat(p, 'disappearing lantern ledger');
  for (const t of ['kept orchard', 'handdeleted quarry', 'disappearing lantern']) assert.equal(await listed(p, t), 1, t + ' not listed');
  const before = await recover(dir);
  assert.ok(opens(before, 'kept orchard ledger'), 'the scan cannot read a stored chat: it checks nothing');
  await deleteByHand(p, 'handdeleted quarry');
  await p.clock.fastForward('02:00:00'); // the disappearing chat's hour is over; the app's minute timer deletes it
  await p.waitForFunction(() => ![...document.querySelectorAll('.hrow .hist')].some((e) => e.textContent.includes('disappearing lantern')), null, { timeout: 10000 });
  await p.waitForTimeout(1500);
  const files = await p.evaluate(async () => { const out = []; try { for await (const [n] of (await navigator.storage.getDirectory()).entries()) out.push(n); } catch { /* none */ } return out; });
  await ctx.close();
  const after = await recover(dir);
  assert.ok(opens(after, 'kept orchard ledger'), 'the kept chat no longer opens from the disk: the scan proves nothing');
  const res = { opfsFiles: files.length, handDeletedOpens: opens(after, 'handdeleted quarry'), expiredOpens: opens(after, 'disappearing lantern') };
  if (expectShred) {
    assert.equal(res.expiredOpens, false, 'an expired disappearing chat opens from the browser files');
    assert.equal(res.handDeletedOpens, false, 'a chat deleted by hand opens from the browser files');
  }
  r[name] = res;
}

await run('opfs', url, true);
await run('noopfs', url + '?noopfs', false);
console.log(JSON.stringify({ r, errors }, null, 1));
if (errors.length) process.exit(1);
