// E2E (demo stack): U-back (Back closes the open sheet on a phone), U-pagekeep (an info page does not stop an answer or
// drop an incognito chat), U-reopen (a reload shows the same chat; never an incognito one; nothing left after a wipe).
// Usage: node tests/browser/back.mjs <appUrl> <outDir> [--no-send]   (--no-send: production, only the Back part, no message)
import { setTool, closeTools } from './_look.mjs';
import { chromium, browserName } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-back';
fs.mkdirSync(out, { recursive: true });
const noSend = process.argv.includes('--no-send');
const b = await chromium.launch();
const errors = [];
async function start(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('dialog', (d) => d.accept());
  await p.goto('about:blank'); await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).first().waitFor({ timeout: 30000 });
  const box = p.locator('.composer textarea');
  const ask = async (t) => { await box.fill(t); await p.locator('.send').click(); await p.locator('.send.stop').waitFor(); };
  const idle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 40000 });
  const users = () => p.locator('.user-text').allTextContents();
  const depth = () => p.evaluate(() => history.state?.r0layer ?? 0);
  const settled = (n) => p.waitForFunction((n) => (history.state?.r0layer ?? 0) === n, n, { timeout: 5000 });
  return { ctx, p, box, ask, idle, users, depth, settled };
}

/** U-taplost: a page opened in the moment a sheet's history entry is being taken away must not be undone. */
async function tapAfterClose() {
  const { p, settled, ctx } = await start({ width: 390, height: 844 }, true);
  for (let k = 0; k < 3; k++) {
    await p.locator('header .badge').click(); await p.locator('.sheet[role=dialog]').waitFor(); await settled(1);
    await p.evaluate(() => { const go = history.go.bind(history); history.go = (n) => { history.go = go; go(n); location.hash = '#/verify'; }; });
    await p.keyboard.press('Escape');
    await p.getByRole('heading', { name: 'Verify an answer receipt' }).waitFor({ timeout: 5000 }); await p.waitForTimeout(300);
    assert.equal(await p.evaluate(() => location.hash), '#/verify');
    await p.evaluate(() => { location.hash = '#/'; }); await p.locator('header .badge').waitFor();
  }
  await ctx.close();
}

async function phoneBack() {
  const { p, ask, idle, settled, ctx } = await start({ width: 390, height: 844 }, true);
  if (!noSend) { await ask('show formatting please'); await idle(); }
  const chatShown = () => p.locator(noSend ? '.empty h2' : '.user-text').waitFor();
  const layers = [
    ['model list', () => p.locator('.model-btn').click(), '.picker .sheet, .picker [role=grid]'],
    ['verification', () => p.locator('header .badge').click(), '.sheet[role=dialog]'],
    ['tools', () => p.locator('.plus').click(), '.tools'], // APP-look: the timer moved behind the plus, into this sheet
    ['side menu', () => p.getByRole('button', { name: 'Menu', exact: true }).click(), '.drawer.open'],
  ];
  for (const [name, open, sel] of layers) {
    await open(); await p.locator(sel).first().waitFor(); await settled(1);
    await p.goBack(); await p.locator(sel).first().waitFor({ state: 'hidden', timeout: 5000 }); await settled(0);
    assert.equal(p.url(), url, `${name}: Back stayed in r0`);
    // closed with Escape or its own control: no step is left behind
    await open(); await settled(1);
    if (sel === '.drawer.open') await p.getByRole('button', { name: 'Close menu' }).click(); else await p.keyboard.press('Escape');
    await p.locator(sel).first().waitFor({ state: 'hidden' }); await settled(0);
  }
  // two layers: the menu over the side menu, one at a time
  await p.getByRole('button', { name: 'Menu', exact: true }).click(); await settled(1);
  await p.locator('.acct-row').click(); await settled(2);
  await p.goBack(); await p.locator('.acct-menu').waitFor({ state: 'hidden' }); assert.equal(await p.locator('.drawer.open').count(), 1);
  // a page from the menu, Back to the chat, and the chat is still there
  await p.locator('.acct-row').click(); await settled(2);
  await p.locator('.acct-menu').getByRole('menuitem', { name: 'About r0' }).click(); // APP-look four fixes (2): a row's page in the same menu, no history step
  await p.locator('.acct-menu').getByRole('menuitem', { name: 'How it works' }).click();
  await p.locator('.page h1').waitFor(); await p.waitForTimeout(300);
  assert.match(p.url(), /#\/how/);
  await p.goBack(); await chatShown(); await settled(0);
  assert.equal(p.url(), url); assert.equal(await p.locator('.drawer.open').count(), 0);
  await p.screenshot({ path: `${out}/phone-after-back.png`, caret: 'initial' });
  await p.goBack(); assert.equal(p.url(), 'about:blank', 'with nothing open, Back leaves as usual');
  await ctx.close();
}

async function pageKeeps() {
  const { p, ask, idle, users, ctx } = await start({ width: 1100, height: 600 }, false);
  await ask('show formatting please'); await idle();
  const full = (await p.locator('.msg.assistant .md').first().innerText()).length;
  // read upwards, visit a page: same place afterwards
  await p.locator('.msgs').evaluate((e) => { e.scrollTop = 60; }); await p.waitForTimeout(150);
  const top = await p.locator('.msgs').evaluate((e) => e.scrollTop);
  await acctItem(p, 'Status'); await p.locator('.page h1').waitFor(); await p.waitForTimeout(200);
  await p.goBack(); await p.locator('.user-text').waitFor(); await p.waitForTimeout(150);
  assert.equal(await p.locator('.msgs').evaluate((e) => e.scrollTop), top, 'scroll position kept');
  await p.getByRole('button', { name: 'New chat', exact: true }).click();
  // a page opened during an answer: it is written to its end
  await ask('show formatting please, second');
  await p.waitForFunction(() => (document.querySelector('.msg.assistant .md')?.textContent.length ?? 0) > 20);
  await acctItem(p, 'How it works'); await p.locator('.page h1').waitFor();
  assert.equal(await p.locator('.msgs').isVisible(), false);
  await p.keyboard.press('Escape'); // must not stop the answer behind the page
  await p.locator('.page a.back').click(); await idle();
  assert.equal((await p.locator('.msg.assistant .md').innerText()).length, full, 'the answer is complete');
  assert.equal(await p.getByText('Stopped').count(), 0);
  // reload: the same chat
  await p.reload(); await p.locator('.user-text').waitFor();
  assert.deepEqual(await users(), ['show formatting please, second']);
  assert.match(await p.evaluate(() => sessionStorage.getItem('r0-open-chat')), /^[0-9a-f]{16}$/);
  // a new chat stays new after a reload
  await p.getByRole('button', { name: 'New chat', exact: true }).click(); await p.reload();
  await p.locator('.hrow').first().waitFor(); await p.waitForTimeout(400); assert.deepEqual(await users(), []);
  // incognito: kept behind a page, never remembered
  await p.locator('.hrow .hist').first().click(); await p.locator('.user-text').waitFor();
  await p.getByRole('button', { name: 'New chat', exact: true }).click();
  await setTool(p, 'Incognito', true); await closeTools(p); await ask('secret plan'); // APP-look: Tools > Incognito await idle();
  assert.equal(await p.evaluate(() => sessionStorage.getItem('r0-open-chat')), null);
  await acctItem(p, 'Status'); await p.locator('.page h1').waitFor(); await p.goBack(); await p.locator('.user-text').waitFor();
  assert.deepEqual(await users(), ['secret plan']);
  await p.reload(); await p.locator('.hrow').first().waitFor(); await p.waitForTimeout(400); assert.deepEqual(await users(), []);
  // an info page opened by a link starts no chat behind it
  const q = await ctx.newPage(); await q.goto(`${url}#/how`); await q.locator('.page h1').waitFor(); await q.waitForTimeout(300);
  assert.equal(await q.locator('.app').count(), 0); await q.close();
  // the panic wipe leaves nothing
  await p.locator('.hrow .hist').first().click(); await p.locator('.user-text').waitFor();
  await acctItem(p, 'Panic wipe'); await p.locator('.acct-menu .panic.armed').click();
  await p.getByText(/erased|removed/i).first().waitFor({ timeout: 15000 }); await p.waitForTimeout(500);
  assert.equal(await p.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('r0-')).length), 0);
  await ctx.close();
}

await Promise.all(noSend ? [phoneBack(), tapAfterClose()] : [phoneBack(), tapAfterClose(), pageKeeps()]);
await b.close();
// production, new profile: this server's free credits for the day may be used up (429 on the claim)
assert.deepEqual(noSend ? errors.filter((e) => !/status of 429/.test(e)) : errors, []);
console.log(`back OK (${browserName})`);
