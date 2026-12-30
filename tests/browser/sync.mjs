// E2E (demo stack): encrypted sync between two browsers through the gateway. Chats, folders and pins arrive on the
// other device, deletions travel, disappearing chats stay home, and the server's copy holds no plaintext.
// Usage: node tests/browser/sync.mjs <appUrl> <outDir> <gatewayDataDir>   (gateway started with R0_SYNC_HOLD_MS=4000)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { acctItem } from './_acct.mjs';
import { setTtl } from './_ttl.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-sync';
const data = process.argv[4] ?? '/tmp/r0t-data';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const r = {};
async function device(width = 1280) {
  const ctx = await b.newContext({ viewport: { width, height: 860 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('dialog', async (d) => { if (d.type() === 'prompt') await d.accept('Work'); else await d.accept(); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return { ctx, p };
}
const drawer = async (p) => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };
const titles = async (p) => { await drawer(p); return (await p.locator('.history .hist > span:first-child').allInnerTexts()).sort(); };
const settings = async (p) => { await drawer(p); await acctItem(p, 'Settings'); await p.getByRole('heading', { name: 'Sync between your devices' }).waitFor(); };
async function ask(p, text, ttl) {
  await p.keyboard.press('Control+Shift+O');
  if (ttl) await setTtl(p, ttl);
  await p.locator('textarea').fill(text);
  await p.keyboard.press('Enter');
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
}
const menuFor = async (p, title) => { await drawer(p); const row = p.locator('.hrow').filter({ hasText: title }).first(); await row.hover(); await row.getByRole('button', { name: `Options for ${title}` }).click(); };
async function syncNow(p) {
  await settings(p);
  await p.getByRole('button', { name: 'Sync now' }).click();
  await p.getByRole('button', { name: 'Sync now' }).waitFor({ timeout: 30000 });
  await p.keyboard.press('Escape');
}

// ---- device A ----
const A = await device();
await ask(A.p, 'sync alpha: greenhouse budget');
await ask(A.p, 'sync bravo: violin lessons');
await ask(A.p, 'sync charlie: disappears', '1h');
await drawer(A.p);
await A.p.getByRole('button', { name: 'New folder' }).click();
await A.p.getByLabel('New folder name').fill('Work');
await A.p.keyboard.press('Enter');
await menuFor(A.p, 'sync alpha: greenhouse budget');
await A.p.getByRole('menuitem', { name: 'Move to folder' }).click();
await A.p.getByRole('menuitemradio', { name: 'Work' }).click();
await settings(A.p);
await A.p.getByRole('button', { name: 'Turn on sync' }).click();
const code = (await A.p.getByLabel('Sync code').innerText()).trim();
assert.match(code, /^r0sync-([a-z2-7]{4}-){12}[a-z2-7]{4}$/);
await A.p.getByText(/Sync is on; last sync/).waitFor({ timeout: 30000 });
await A.p.getByRole('button', { name: 'Copy code' }).scrollIntoViewIfNeeded();
await A.p.screenshot({ path: `${out}/61-sync-on-desktop.png` });
const lost = A.p.getByText('Lost a device? With the sync code you can delete the synced copy from any computer');
await lost.scrollIntoViewIfNeeded();
await A.p.screenshot({ path: `${out}/sync-lost-device.png` });
await A.p.keyboard.press('Escape');

// the server's copy: one mailbox, ciphertext only
const dir = path.join(data, 'sync');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
assert.equal(files.length, 1);
const stored = fs.readFileSync(path.join(dir, files[0]), 'utf8');
for (const s of ['greenhouse', 'violin', 'Work', 'disappears', code.slice(7, 19)]) assert.ok(!stored.includes(s), 'plaintext on server: ' + s);
r.server = { mailboxes: files.length, bytes: stored.length };

// ---- device B (phone size): joins with the code ----
const B = await device(390);
await ask(B.p, 'sync delta: from the phone');
await settings(B.p);
await B.p.getByRole('button', { name: 'I have a code from another device' }).click();
await B.p.getByLabel(/Sync code from your other device/).fill(code.toUpperCase().replace(/-/g, ' '));
await B.p.screenshot({ path: `${out}/62-sync-join-mobile.png` });
await B.p.getByRole('button', { name: 'Join and sync' }).click();
await B.p.getByText(/Sync is on; last sync .* \(\d+ received/).waitFor({ timeout: 30000 });
await B.p.screenshot({ path: `${out}/63-sync-joined-mobile.png` });
await B.p.keyboard.press('Escape');
assert.deepEqual(await titles(B.p), ['sync alpha: greenhouse budget', 'sync bravo: violin lessons', 'sync delta: from the phone']);
await B.p.locator('.hsec-toggle', { hasText: 'Work' }).waitFor();
// the synced chat opens with its answer and receipt
await B.p.locator('.history .hist').filter({ hasText: 'greenhouse' }).first().click();
await B.p.getByRole('button', { name: 'Receipt' }).first().waitFor();
await B.p.keyboard.press('Escape');

// ---- back on A: B's chat arrives ----
await syncNow(A.p);
assert.deepEqual(await titles(A.p), ['sync alpha: greenhouse budget', 'sync bravo: violin lessons', 'sync charlie: disappears', 'sync delta: from the phone']);
// item 45: B's key log head came with sync; A checks it against the log it verified
await A.p.evaluate(() => { location.hash = '#/integrity'; });
const dev = A.p.getByText(/Your other devices saw the same key log/);
await dev.waitFor({ timeout: 60000 });
const devText = await A.p.locator('li, .check').filter({ hasText: 'Your other devices saw the same key log' }).first().innerText();
assert.match(devText, /1 other device: device [0-9a-f]{4} \(head of .*\) (same|earlier state|later state)/);
await dev.scrollIntoViewIfNeeded();
await A.p.screenshot({ path: `${out}/sync-devices-keylog.png` });
r.deviceHeads = devText.replace(/\s+/g, ' ').slice(0, 140);
await A.p.evaluate(() => { location.hash = '#/'; });

// ---- delete on B travels to A ----
await menuFor(B.p, 'sync bravo: violin lessons');
await B.p.getByRole('menuitem', { name: 'Delete' }).click();
await syncNow(B.p);
await syncNow(A.p);
assert.ok(!(await titles(A.p)).includes('sync bravo: violin lessons'), 'deletion did not reach A');
r.devices = { A: (await titles(A.p)).length, B: (await titles(B.p)).length };

// ---- turn off and delete the server copy ----
await settings(A.p);
await A.p.getByRole('button', { name: 'Turn off and delete the synced copy' }).click();
await A.p.getByRole('button', { name: 'Turn on sync' }).waitFor({ timeout: 30000 });
assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length, 0);
r.deleted = 'server copy removed';

// ---- review 97c: B still has sync on and writes again; panic wipe on B deletes that synced copy too ----
await ask(B.p, 'sync delta: after the reset');
// review 110: right after the delete, the server refuses uploads to that copy (the demo gateway runs with
// R0_SYNC_HOLD_MS=4000), then B makes it again
await syncNow(B.p);
assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length, 0, 'an upload right after the delete made the copy again');
r.hold = 'upload refused right after the delete';
await B.p.waitForTimeout(4500);
await syncNow(B.p);
assert.ok(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length > 0, 'B did not re-create the mailbox');
await B.p.locator('.msgs').click({ position: { x: 5, y: 5 } });
await B.p.keyboard.press('Control+Shift+X');
await B.p.getByRole('menuitem', { name: 'Press again to erase everything' }).first().waitFor();
await B.p.keyboard.press('Control+Shift+X');
await B.p.getByText('Erased.').waitFor({ timeout: 15000 });
const erased = await B.p.locator('.onboard').innerText();
assert.match(erased, /encrypted synced copy on r0's server was deleted too/);
assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length, 0, 'panic left the synced copy');
await B.p.screenshot({ path: `${out}/sync-panic-erased.png` });
r.panic = 'synced copy deleted';
await b.close();
assert.deepEqual(errors.filter((e) => !/favicon|402|403|404|429/.test(e)), []);
console.log(JSON.stringify(r, null, 1));
