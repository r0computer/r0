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
import { webcrypto as wc } from 'node:crypto';
const url = (process.argv[2] ?? 'http://127.0.0.1:14173/').replace(/\/?$/, '/');
const out = process.argv[3] ?? '/tmp/r0-wipedisk';
fs.mkdirSync(out, { recursive: true });
const errors = [];
const r = {};
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;

/** Every file under `dir`, as bytes. */
const files = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f));
/** What someone with the profile's files can open: tries every serialised AES or HKDF key on every sealed record. */
async function recover(dir) {
  const bufs = files(dir);
  const keys = [], names = new Set(), sealed = [];
  for (const b of bufs) {
    // Blink's CryptoKey serialisation: 'K', subtag 1 (AES) or 6 (KDF), ... then a 32-byte length and the raw key.
    for (let i = 0; i < b.length - 40; i++) if (b[i] === 0x4b && (b[i + 1] === 0x01 || b[i + 1] === 0x06)) for (let j = i + 2; j < i + 8; j++) if (b[j] === 0x20 && j + 33 <= b.length) keys.push(Buffer.from(b.subarray(j + 1, j + 33)));
    const lat = b.toString('latin1');
    for (const m of lat.matchAll(/v2\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{24,})/g)) sealed.push([m[1], m[2]]);
    let cur = '';
    for (let i = 0; i + 1 < b.length; i++) { const c = String.fromCharCode(b[i + 1]); if (b[i] === 0 && /[a-z0-9:_-]/i.test(c)) { cur += c; i++; } else { if (cur.length >= 4) names.add(cur); cur = ''; } }
  }
  const d64 = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const cand = [];
  for (const k of keys) {
    try { cand.push(['aes', await wc.subtle.importKey('raw', k, 'AES-GCM', false, ['decrypt'])]); } catch { /* not AES */ }
    try { // a device base key: with every 32-byte run in an OPFS-like file left on disk as the salt
      const base = await wc.subtle.importKey('raw', k, 'HKDF', false, ['deriveKey']);
      for (const b of bufs.filter((x) => x.length === 32)) cand.push(['shredded', await wc.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: b, info: new TextEncoder().encode('r0 vault device key v2') }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt'])]);
    } catch { /* not a KDF key */ }
  }
  const opened = new Set(), byKind = { aes: new Set(), shredded: new Set() };
  for (const [kind, k] of cand) for (const [iv, ct] of sealed) for (const n of names) {
    try { await wc.subtle.decrypt({ name: 'AES-GCM', iv: d64(iv), additionalData: new TextEncoder().encode('r0-vault/' + n) }, k, d64(ct)); opened.add(n); byKind[kind].add(n); break; } catch { /* no */ }
  }
  return { keys: keys.length, sealed: sealed.length, opened: [...opened], oldForm: [...byKind.aes], newForm: [...byKind.shredded] };
}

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
  await p.getByText('Device key only').click();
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
