// SA-wipedisk (demo stack, Chromium with a profile on disk): after a panic wipe, nothing in the browser's files opens.
// Chromium's IndexedDB (LevelDB) keeps deleted records and the device key in its files until a later compaction; the
// vault key now mixes in a separate shred file (OPFS) that panic deletes first. This test reads the profile's raw
// files the way someone holding the disk would: it finds every stored AES/HKDF key and every sealed record, and
// tries each key (directly, and with any 32 bytes left in the profile as the shred) on each record.
//  1. New vault: lock has shred, the shred file exists, a chat works; after panic no record opens from the disk.
//  2. A browser that cannot write the shred file (?noopfs removes createWritable): the vault is made as before.
//  3. That older vault, opened where the file can be written: moved to a shredded key at unlock, the chat still there.
// Usage: node tests/browser/wipedisk.mjs <appUrl> <outDir>
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { recover } from './_diskscan.mjs';
const url = (process.argv[2] ?? 'http://127.0.0.1:14173/').replace(/\/?$/, '/');
const out = process.argv[3] ?? '/tmp/r0-wipedisk';
fs.mkdirSync(out, { recursive: true });
const errors = [];
const r = {};
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;

async function profile(name) {
  const dir = path.join(out, name);
  fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { viewport: { width: 1200, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  // ?noopfs: this page acts like a browser that cannot write files in OPFS (older Safari versions, Firefox private windows)
  await ctx.addInitScript(() => { if (location.search.includes('noopfs')) delete FileSystemFileHandle.prototype.createWritable; });
  const p = ctx.pages()[0] ?? await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  p.on('dialog', (d) => d.accept());
  return { dir, ctx, p };
}
const state = (p) => p.evaluate(async () => {
  const meta = await new Promise((res) => { const o = indexedDB.open('r0-vault'); o.onsuccess = () => { const d = o.result; if (!d.objectStoreNames.contains('meta')) { d.close(); return res(undefined); } const q = d.transaction('meta').objectStore('meta').get('vault'); q.onsuccess = () => { d.close(); res(q.result); }; }; o.onerror = () => res(undefined); });
  let file = false;
  try { await (await navigator.storage.getDirectory()).getFileHandle('r0-vault-shred'); file = true; } catch { /* none */ }
  return { method: meta?.method, shred: meta?.shred, file };
});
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
  await p.waitForTimeout(1500);
}
async function panic(p) {
  await p.locator('.msgs').click({ position: { x: 5, y: 5 } });
  await p.keyboard.press('Control+Shift+X');
  await p.getByRole('menuitem', { name: 'Press again to erase everything' }).first().waitFor();
  await p.keyboard.press('Control+Shift+X');
  await p.getByText('Erased.').waitFor({ timeout: 10000 });
  await p.waitForTimeout(2500);
}

// --- 1. new vault ---
{
  const { dir, ctx, p } = await profile('new');
  await setup(p, url);
  assert.deepEqual(await state(p), { method: 'device', shred: 1, file: true }, 'a new vault has no shred');
  await chat(p, 'shredded vault question');
  await p.reload();
  await p.locator('.user-text', { hasText: 'shredded vault question' }).first().waitFor({ timeout: 30000 }); // unlocks by itself after a reload
  const before = await recover(dir);
  assert.ok(before.sealed > 0 && before.keys > 0, 'the disk scan found no sealed records or keys: it checks nothing');
  // While the vault exists a device key is on this disk by design; opening it here shows the scan can open the new form.
  assert.ok(before.newForm.some((n) => n.startsWith('chat:')), 'the scan cannot open a shredded vault even with its shred file: it checks nothing');
  await panic(p);
  assert.equal((await state(p)).file, false, 'shred file left after panic');
  await ctx.close();
  const after = await recover(dir);
  assert.deepEqual(after.opened, [], 'records opened from the disk after panic: ' + after.opened.join(', '));
  r.newVault = { sealedOnDiskAfterPanic: after.sealed, keysOnDisk: after.keys, opened: 0 };
}

// --- 2 + 3. older vault (no shred), then the move at unlock ---
{
  const { dir, ctx, p } = await profile('old');
  await setup(p, url + '?noopfs');
  assert.deepEqual(await state(p), { method: 'device', shred: undefined, file: false }, 'without OPFS writes the vault must be made as before');
  await chat(p, 'question from before the shred');
  const old = await recover(dir);
  assert.ok(old.opened.some((n) => n.startsWith('chat:')), 'the test cannot see the old-form exposure, so it cannot show the move ends it');
  r.noOpfs = { shred: false, chatWorks: true };
  await p.goto(url);
  await p.locator('.user-text', { hasText: 'question from before the shred' }).first().waitFor({ timeout: 30000 });
  await p.waitForFunction(async () => { try { await (await navigator.storage.getDirectory()).getFileHandle('r0-vault-shred'); return true; } catch { return false; } }, null, { timeout: 15000, polling: 300 });
  await p.waitForTimeout(1000);
  assert.deepEqual(await state(p), { method: 'device', shred: 1, file: true }, 'the older vault was not moved to a shredded key');
  await chat(p, 'question after the move');
  await p.reload();
  await p.locator('.user-text', { hasText: 'question after the move' }).first().waitFor({ timeout: 30000 });
  await p.screenshot({ path: `${out}/wipedisk-moved.png`, caret: 'initial' });
  await panic(p);
  await ctx.close();
  const after = await recover(dir);
  // Copies sealed under the old key before the move may still be in the database files (until the browser compacts
  // them; docs/security.md says so); nothing in the shredded form may open, and the chat written after the move is not
  // readable in any form.
  assert.deepEqual(after.newForm, [], 'shredded records opened from the disk after panic: ' + after.newForm.join(', '));
  assert.ok(after.oldForm.every((n) => !n.startsWith('chat:') || old.opened.includes(n)), 'a chat made after the move opened: ' + after.oldForm.join(', '));
  r.moved = { shred: 1, oldFormLeftUntilCompaction: after.oldForm, newFormOpened: 0 };
}

console.log(JSON.stringify({ r, errors }, null, 1));
if (errors.length) process.exit(1);
