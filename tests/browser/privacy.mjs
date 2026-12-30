// E2E (demo stack): incognito chats are never written to storage; panic wipe removes everything r0 keeps in the browser.
// Inspects IndexedDB and localStorage directly. Usage: node tests/browser/privacy.mjs <appUrl> <outDir>
import { setTool, closeTools } from './_look.mjs';
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-privacy';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
let dialogs = [];
let acceptDialogs = false;
p.on('dialog', async (d) => { dialogs.push(d.message()); acceptDialogs ? await d.accept() : await d.dismiss(); });
const r = {};
const waitIdle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
const storage = () => p.evaluate(async () => {
  const dbs = (await indexedDB.databases?.()) ?? [];
  let keys = [];
  if (dbs.some((d) => d.name === 'r0-vault')) {
    keys = await new Promise((res) => { const o = indexedDB.open('r0-vault'); o.onsuccess = () => { const d = o.result; if (!d.objectStoreNames.contains('kv')) { d.close(); return res([]); } const q = d.transaction('kv').objectStore('kv').getAllKeys(); q.onsuccess = () => { d.close(); res(q.result.map(String)); }; }; o.onerror = () => res([]); });
  }
  return { dbs: dbs.map((d) => d.name), keys, local: Object.keys(localStorage).filter((k) => k.startsWith('r0-')), session: Object.keys(sessionStorage).filter((k) => k.startsWith('r0-')) };
});

await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });

// --- incognito ---
await setTool(p, 'Incognito', true); await closeTools(p); // APP-look: Incognito is behind the plus
await p.getByText('Incognito: this chat is not saved').waitFor();
await p.locator('textarea').fill('incognito secret question ZQX');
await p.keyboard.press('Control+Enter');
await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
await waitIdle();
await p.screenshot({ path: `${out}/17-incognito-desktop.png` });
let s = await storage();
assert.equal(s.keys.filter((k) => k.startsWith('chat:')).length, 0, 'incognito chat written to the vault');
assert.equal(await p.locator('.history .hist', { hasText: 'incognito secret' }).count(), 0, 'incognito chat listed in history');
await p.getByLabel('Search chats on this device').fill('ZQX');
await p.getByText('No chats on this device match.').waitFor();
await p.getByLabel('Search chats on this device').fill('');
// leaving asks first; dismissing keeps the chat
await p.keyboard.press('Control+Shift+O');
assert.match(dialogs.pop() ?? '', /Leave this incognito chat/);
assert.equal(await p.getByText('incognito secret question ZQX').count(), 1);
// accept: gone, and the next chat is still incognito
acceptDialogs = true;
await p.keyboard.press('Control+Shift+O');
await p.getByText('incognito secret question ZQX').waitFor({ state: 'detached' });
await p.getByText('Incognito: this chat is not saved').waitFor();
r.incognito = { vaultChatKeys: 0, listed: 0, searchable: false, leavePrompt: true };
// turning incognito off, then a normal chat is saved
await setTool(p, 'Incognito', false); await closeTools(p);
await p.locator('textarea').fill('normal saved chat');
await p.keyboard.press('Control+Enter');
await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
await waitIdle();
s = await storage();
assert.ok(s.keys.some((k) => k.startsWith('chat:')), 'normal chat not saved');
assert.ok(s.local.length > 0);
r.beforePanic = { keys: s.keys.length, local: s.local };

// --- panic: arming times out ---
await acctItem(p, 'Panic wipe');
await p.getByRole('menuitem', { name: 'Press again to erase everything' }).waitFor();
await p.waitForTimeout(4500);
await p.getByRole('menuitem', { name: 'Panic wipe' }).first().waitFor();
assert.ok((await storage()).keys.length > 0, 'disarmed panic must not wipe');
// --- panic: shortcut twice ---
await p.locator('.msgs').click({ position: { x: 5, y: 5 } });
await p.keyboard.press('Control+Shift+X');
await p.getByRole('menuitem', { name: 'Press again to erase everything' }).first().waitFor();
await p.screenshot({ path: `${out}/18-panic-armed-desktop.png` });
await p.keyboard.press('Control+Shift+X');
await p.getByText('Erased.').waitFor({ timeout: 10000 });
await p.screenshot({ path: `${out}/19-erased-desktop.png` });
s = await storage();
assert.ok(!s.dbs.includes('r0-vault'), 'vault database still exists: ' + s.dbs.join(','));
assert.deepEqual(s.local, []);
assert.deepEqual(s.session, []);
const cachesLeft = await p.evaluate(async () => (await caches.keys()).length);
assert.equal(cachesLeft, 0);
r.afterPanic = { dbs: s.dbs, local: s.local, caches: cachesLeft };
await p.getByRole('button', { name: 'Start again' }).click();
await p.getByText('Skip intro').waitFor(); // even the "seen the intro" flag is gone
r.startAgain = 'intro shown';

// --- mobile: incognito banner + panic in the drawer, no horizontal overflow ---
const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } })).newPage();
m.on('pageerror', (e) => errors.push(String(e)));
m.on('dialog', (d) => d.accept());
const overflow = () => m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
await m.goto(url);
await m.getByText('Skip intro').click();
await m.getByText('Start without a lock').click();
await m.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await setTool(m, 'Incognito', true); await closeTools(m);
await m.getByText('Incognito: this chat is not saved').waitFor();
await m.locator('textarea').fill('mobile incognito');
await m.keyboard.press('Control+Enter');
await m.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
assert.equal(await overflow(), false, 'mobile incognito overflows');
await m.screenshot({ path: `${out}/20-incognito-mobile.png` });
await m.getByRole('button', { name: 'Menu', exact: true }).click();
await acctItem(m, 'Panic wipe');
await m.getByRole('menuitem', { name: 'Press again to erase everything' }).first().waitFor();
assert.equal(await overflow(), false, 'mobile drawer overflows');
await m.screenshot({ path: `${out}/21-panic-armed-mobile.png` });
await m.getByRole('menuitem', { name: 'Press again to erase everything' }).first().click();
await m.getByText('Erased.').waitFor({ timeout: 10000 });
assert.equal(await overflow(), false);
await m.screenshot({ path: `${out}/22-erased-mobile.png` });
r.mobile = 'ok';

console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
