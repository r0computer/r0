// U-menu (demo stack): a chat row's "..." menu is never clipped by the scrolling chat list. Desktop: the menu near the
// bottom of the window opens upward and every action is visible and clickable. Phone (390x844): a bottom sheet with
// every action and Cancel. Usage: node tests/browser/rowmenu.mjs <appUrl> <outDir>  (R0_BROWSER=webkit for Safari)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-rowmenu';
fs.mkdirSync(out, { recursive: true });
const ACTIONS = ['Pin', 'Move to folder', 'Rename', 'Save as text (not encrypted)', 'Download audit file', 'Delete'];
const b = await chromium.launch();
const r = {};

async function setup(viewport, phone) {
  const ctx = await b.newContext({ viewport, hasTouch: phone, isMobile: phone, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return { ctx, p, errors };
}
async function ask(p, text, full = false, phone = false) {
  await p.keyboard.press('Control+Shift+O');
  if (!phone) await p.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA', null, { timeout: 5000 }); // U-newfocus
  await p.locator('textarea').fill(text);
  await p.locator('textarea').press('Control+Enter');
  if (!full) { await p.locator('.send.stop').click(); await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 }); return; } // one whole answer is enough: this test is about the menu
  await p.getByRole('button', { name: 'Copy answer' }).last().waitFor({ timeout: 30000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
}
/** Every action is inside the window and is the topmost element at its own centre (so nothing covers or clips it). */
async function allVisible(p) {
  return p.evaluate((names) => names.map((n) => {
    const el = [...document.querySelectorAll('.row-menu [role^="menuitem"]')].find((x) => x.textContent.trim() === n);
    if (!el) return `${n}: missing`;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight + 0.5 || r.left < 0 || r.right > innerWidth + 0.5) return `${n}: outside window`;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return el.contains(hit) ? 'ok' : `${n}: covered or clipped`;
  }), ACTIONS);
}

// Desktop, short window: many chats so the list scrolls; open the menu of the lowest visible row.
const desktop = (async () => {
  const { ctx, p, errors } = await setup({ width: 1280, height: 720 }, false);
  for (let i = 1; i <= 16; i++) await ask(p, `menu test chat number ${i}`, i === 1);
  const rows = p.locator('.history .hrow');
  const n = await rows.count();
  const hb = await p.locator(".history").boundingBox(); assert.ok(await p.locator(".history").evaluate((e) => e.scrollHeight > e.clientHeight + 20), "the list scrolls");
  let low;
  for (let i = n - 1; i >= 0; i--) { const bb = await rows.nth(i).boundingBox(); if (bb && bb.y + bb.height <= hb.y + hb.height) { low = rows.nth(i); break; } }
  await low.hover();
  const btn = low.locator('button.more');
  await btn.click();
  await p.locator('.row-menu').waitFor();
  assert.deepEqual(await allVisible(p), ACTIONS.map(() => 'ok'));
  const mb = await p.locator('.row-menu').boundingBox(), bb = await btn.boundingBox();
  const roomBelow = 720 - (bb.y + bb.height) - 10;
  if (mb.height > roomBelow) assert.ok(mb.y + mb.height <= bb.y + 1, 'opens upward when there is no room below');
  else assert.ok(mb.y >= bb.y + bb.height - 1, 'opens downward when it fits');
  r.desktopFlip = mb.y < bb.y ? 'up' : 'down';
  r.desktopFirst = 'ok';
  await p.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Pin', null, { timeout: 3000 }); // focus on the first action
  await p.keyboard.press('ArrowDown');
  assert.equal(await p.evaluate(() => document.activeElement?.textContent?.trim()), 'Move to folder');
  await p.screenshot({ path: `${out}/rowmenu-desktop.png`, caret: 'initial' });
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('.row-menu').count(), 0);
  // the top row still opens downward; scrolling the list closes the menu
  const top = rows.first(); await top.hover(); await top.locator('button.more').click();
  const tb = await top.locator('button.more').boundingBox(), tm = await p.locator('.row-menu').boundingBox();
  assert.ok(tm.y >= tb.y + tb.height - 1, 'opens downward with room below');
  await p.locator('.history').evaluate((e) => { e.scrollTop += 40; });
  await p.locator('.row-menu').waitFor({ state: 'detached', timeout: 3000 });
  r.desktopDown = 'ok';
  // a tall menu (Move to folder with many folders) near the bottom opens upward and stays whole
  for (let i = 1; i <= 8; i++) {
    await p.locator('.newfolder').click();
    await p.getByLabel('New folder name').fill(`Folder ${i}`);
    await p.getByLabel('New folder name').press('Control+Enter');
    await p.locator('.hsec-name', { hasText: `Folder ${i}` }).waitFor();
  }
  await p.locator(".history").evaluate((e) => { e.scrollTop = e.scrollHeight; }); await p.waitForTimeout(200);
  const rows2 = p.locator('.history .hrow');
  const hb2 = await p.locator('.history').boundingBox();
  let low2;
  for (let i = (await rows2.count()) - 1; i >= 0; i--) { const bb2 = await rows2.nth(i).boundingBox(); if (bb2 && bb2.y + bb2.height <= hb2.y + hb2.height) { low2 = rows2.nth(i); break; } }
  await low2.hover(); await low2.locator('button.more').click();
  await p.getByRole('menuitem', { name: 'Move to folder' }).click();
  await p.getByRole('menuitemradio', { name: 'No folder' }).waitFor();
  const names = await p.locator('.row-menu [role^="menuitem"]').allInnerTexts();
  assert.equal(names.length, 10, '8 folders + No folder + New folder');
  const vis = await p.evaluate(() => [...document.querySelectorAll('.row-menu [role^="menuitem"]')].map((el) => { const r = el.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.top >= 0 && r.bottom <= innerHeight && el.contains(h); }));
  assert.ok(vis.every(Boolean), 'every folder choice visible');
  const m2 = await p.locator('.row-menu').boundingBox(), b2 = await low2.locator('button.more').boundingBox();
  r.tallMenu = m2.y + m2.height <= b2.y + 1 ? 'opens up, all visible' : 'opens down, all visible';
  await p.screenshot({ path: `${out}/rowmenu-desktop-tall.png`, caret: 'initial' });
  await p.keyboard.press('Escape');
  // 12 folders: opens on the side with more room, stays inside the window, scrolls if needed
  for (let i = 9; i <= 12; i++) {
    await p.locator('.newfolder').click();
    await p.getByLabel('New folder name').fill(`Folder ${i}`);
    await p.getByLabel('New folder name').press('Control+Enter');
    await p.locator('.hsec-name', { hasText: `Folder ${i}` }).waitFor();
  }
  await p.locator('.history').evaluate((e) => { e.scrollTop = e.scrollHeight; }); await p.waitForTimeout(200);
  const hb3 = await p.locator('.history').boundingBox();
  let low3;
  for (let i = (await rows2.count()) - 1; i >= 0; i--) { const bb3 = await rows2.nth(i).boundingBox(); if (bb3 && bb3.y + bb3.height <= hb3.y + hb3.height) { low3 = rows2.nth(i); break; } }
  await low3.hover(); await low3.locator('button.more').click();
  await p.getByRole('menuitem', { name: 'Move to folder' }).click();
  await p.getByRole('menuitemradio', { name: 'Folder 12' }).waitFor();
  const m3 = await p.locator('.row-menu').boundingBox(), b3 = await low3.locator('button.more').boundingBox();
  assert.ok(m3.y >= 0 && m3.y + m3.height <= 720 + 0.5, 'inside the window');
  const dir3 = m3.y + m3.height <= b3.y + 1 ? 'up' : 'down';
  await p.getByRole('menuitemradio', { name: 'Folder 12' }).scrollIntoViewIfNeeded();
  await p.getByRole('menuitemradio', { name: 'Folder 12' }).click();
  await p.locator('.row-menu').waitFor({ state: 'detached' });
  r.tallest = `12 folders: opens ${dir3} on the side with more room, inside the window, last folder reachable`;
  assert.deepEqual(errors, []);
  await ctx.close();
})();

// Phone: bottom sheet with every action and Cancel.
const phone = (async () => {
  const { ctx, p, errors } = await setup({ width: 390, height: 844 }, true);
  for (let i = 1; i <= 3; i++) await ask(p, `phone menu chat ${i}`, i === 1, true);
  await p.getByRole('button', { name: 'Menu', exact: true }).click();
  const row = p.locator('.history .hrow').last();
  await row.locator('button.more').click();
  const sheet = p.locator('.row-menu.sheet');
  await sheet.waitFor();
  assert.deepEqual(await allVisible(p), ACTIONS.map(() => 'ok'));
  const sb = await sheet.boundingBox();
  assert.ok(Math.abs(sb.y + sb.height - 844) < 2 && sb.width >= 389, 'sheet at the bottom, full width');
  await p.screenshot({ path: `${out}/rowmenu-phone.png`, caret: 'initial' });
  await p.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await p.locator('.row-menu').count(), 0);
  await row.locator('button.more').click();
  await p.locator('.menu-backdrop').click({ position: { x: 200, y: 40 } });
  assert.equal(await p.locator('.row-menu').count(), 0, 'tap outside closes');
  await row.locator('button.more').click(); await sheet.waitFor();
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('.row-menu').count(), 0, 'Escape closes (U-dismiss)');
  r.phoneSheet = 'ok';
  assert.deepEqual(errors, []);
  await ctx.close();
})();
await Promise.all([desktop, phone]);
console.log(JSON.stringify(r, null, 1));
await b.close();
