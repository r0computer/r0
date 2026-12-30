// E2E (demo stack): local search, pins, folders, rename, delete; persistence across reload; search makes no requests.
// Usage: node tests/browser/organize.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-organize';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
p.on('dialog', async (d) => { if (d.type() === 'prompt') await d.accept('Travel'); else await d.accept(); });
const r = {};
const titles = () => p.locator('.history .hist > span:first-child').allInnerTexts();
const waitIdle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
async function ask(text) {
  await p.keyboard.press('Control+Shift+O');
  await p.locator('textarea').fill(text);
  await p.keyboard.press('Enter');
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  await waitIdle();
}
const menuFor = async (title) => { const row = p.locator('.hrow').filter({ hasText: title }).first(); await row.hover(); await row.getByRole('button', { name: `Options for ${title}` }).click(); };

await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await ask('alpha quarterly budget review');
await ask('bravo hiking trip to Zürich');
await ask('charlie notes about lifetimes');
assert.deepEqual((await titles()).sort(), ['alpha quarterly budget review', 'bravo hiking trip to Zürich', 'charlie notes about lifetimes']);

// pin
await menuFor('alpha quarterly budget review');
await p.getByRole('menuitem', { name: 'Pin' }).click();
await p.locator('.hsec-toggle', { hasText: 'Pinned' }).waitFor();
// new folder via drawer link, move a chat into it
await p.getByRole('button', { name: 'New folder' }).click();
await p.getByLabel('New folder name').fill('Work');
await p.keyboard.press('Enter');
await p.locator('.hsec-toggle', { hasText: 'Work' }).waitFor();
await menuFor('charlie notes about lifetimes');
await p.getByRole('menuitem', { name: 'Move to folder' }).click();
await p.getByRole('menuitemradio', { name: 'Work' }).click();
await p.locator('.hsec').filter({ has: p.locator('.hsec-toggle', { hasText: 'Work' }) }).getByText('charlie notes about lifetimes').waitFor();
// new folder from the move menu (prompt -> "Travel")
await menuFor('bravo hiking trip to Zürich');
await p.getByRole('menuitem', { name: 'Move to folder' }).click();
await p.getByRole('menuitem', { name: 'New folder' }).click();
await p.locator('.hsec').filter({ has: p.locator('.hsec-toggle', { hasText: 'Travel' }) }).getByText('bravo hiking trip to Zürich').waitFor();
// rename
await menuFor('charlie notes about lifetimes');
await p.getByRole('menuitem', { name: 'Rename' }).click();
await p.getByLabel('Chat title').fill('Rust notes');
await p.keyboard.press('Enter');
await p.getByText('Rust notes').waitFor();
// keep chatting in the renamed (open) chat: the new title must survive the save
await p.locator('textarea').fill('one more question');
await p.keyboard.press('Enter');
await p.locator('.msg.assistant').nth(1).getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
await waitIdle();
await p.getByText('Rust notes').waitFor();
assert.equal(await p.getByText('charlie notes about lifetimes', { exact: true }).locator('xpath=ancestor::nav').count(), 0, 'old title came back after saving');
const sectionsBefore = await p.locator('.hsec-toggle').allInnerTexts();
await p.screenshot({ path: `${out}/13-folders-desktop.png` });
r.organize = sectionsBefore.map((s) => s.replace(/\n/g, ' '));

// search: no network requests while typing and showing results
const reqs = [];
const onReq = (q) => reqs.push(q.url());
p.on('request', onReq);
await p.keyboard.press('Control+k');
assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('type')), 'search');
await p.keyboard.type('zurich', { delay: 30 });
await p.locator('.hit').first().waitFor();
const hits = await p.locator('.hit-title').allInnerTexts();
assert.deepEqual(hits, ['bravo hiking trip to Zürich']);
await p.locator('#app').evaluate(() => new Promise((res) => setTimeout(res, 300)));
await p.screenshot({ path: `${out}/14-search-desktop.png` });
await p.keyboard.press('Control+a'); await p.keyboard.type('canned answer');
await p.waitForTimeout(400);
const many = await p.locator('.hit').count();
assert.equal(many, 3, 'all demo answers contain "canned"');
assert.equal(await p.locator('.hit mark').first().innerText().then((t) => t.toLowerCase()), 'canned');
await p.keyboard.press('Control+a'); await p.keyboard.type('nothingmatchesthis');
await p.getByText('No chats on this device match.').waitFor();
p.off('request', onReq);
assert.deepEqual(reqs, [], 'search made network requests');
r.search = { hits, many, requests: reqs.length };
await p.keyboard.press('Escape');

// persistence across reload (device-key vault unlocks by itself)
await p.reload();
await p.locator('.hsec-toggle', { hasText: 'Pinned' }).waitFor({ timeout: 20000 });
assert.deepEqual(await p.locator('.hsec-toggle').allInnerTexts(), sectionsBefore);
r.persist = 'ok';

// delete folder keeps chats; delete chat removes it
await p.locator('.hsec-head').filter({ hasText: 'Travel' }).hover();
await p.getByRole('button', { name: 'Options for folder Travel' }).click();
await p.getByRole('menuitem', { name: 'Delete folder' }).click();
await p.locator('.hsec-toggle', { hasText: 'Travel' }).waitFor({ state: 'detached', timeout: 5000 });
assert.equal(await p.getByText('bravo hiking trip to Zürich').count(), 1, 'chat kept after its folder was deleted');
await menuFor('Rust notes');
await p.getByRole('menuitem', { name: 'Delete' }).click();
await p.getByText('Rust notes').waitFor({ state: 'detached', timeout: 5000 });
r.delete = 'ok';

console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
