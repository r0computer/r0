// E2E (demo stack): what the user does while an answer is being written. U-midanswer (open another chat, set the timer,
// rename, delete, leave incognito, reload), U-follow (the list follows, stops when scrolled up) and U-draft (unsent text).
// Usage: node tests/browser/midanswer.mjs <appUrl> <outDir>
import { tool } from './_look.mjs';
// APP-look: the disappearing timer is behind the plus (Tools > Disappearing, a sub page with the four choices); the
// row shows the timer ("Off", "1 week"), and a chat with a timer shows a "Gone in 1 week" chip in the box.
const TTL_LABEL = { null: 'Off', '1h': '1 hour', '1d': '1 day', '1w': '1 week' };
async function closeTools(p) { const t = p.locator('.tools'); for (let i = 0; i < 3 && (await t.count()); i++) { await t.locator('button').first().focus().catch(() => {}); await p.keyboard.press('Escape'); await p.waitForTimeout(100); } await t.waitFor({ state: 'detached' }); }
async function setTtl(p, ttl) { await tool(p, 'Disappearing'); await p.locator('.tools [role=menuitemradio]').filter({ hasText: new RegExp(`^${TTL_LABEL[String(ttl)]}`) }).click(); await closeTools(p); }
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-midanswer';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
async function start(viewport) {
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  if (process.env.R0_NO_FIELD_SIZING === '1') await ctx.addInitScript(() => { const s = CSS.supports.bind(CSS); CSS.supports = (...a) => (a[0] === 'field-sizing' ? false : s(...a)); document.addEventListener('DOMContentLoaded', () => { for (const x of document.styleSheets) for (const r of x.cssRules) if (r.style?.fieldSizing) r.style.removeProperty('field-sizing'); }); });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('dialog', (d) => d.accept());
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const phone = viewport.width < 760;
  const h = {
    p, ctx,
    box: p.locator('.composer textarea'),
    idle: () => p.locator('.send:not(.stop)').waitFor({ timeout: 40000 }),
    ask: async (t) => { await h.box.fill(t); await p.locator('.send').click(); await p.locator('.send.stop').waitFor(); await p.waitForFunction(() => ([...document.querySelectorAll('.msg.assistant .md')].at(-1)?.textContent.length ?? 0) > 20, null, { timeout: 30000 }); },
    users: () => p.locator('.user-text').allTextContents(),
    hist: () => p.locator('.hrow .hist > span:first-child').allTextContents(),
    menu: async (f) => { if (phone) await p.getByRole('button', { name: 'Menu', exact: true }).click(); await f(); },
    fresh: () => h.menu(() => p.getByRole('button', { name: 'New chat', exact: true }).click()),
    scroll: () => p.evaluate(() => { const m = document.querySelector('.msgs'); return { top: m.scrollTop, end: m.scrollHeight - m.clientHeight }; }),
  };
  return h;
}

async function chatActions() {
  const h = await start({ width: 1100, height: 700 }); const { p } = h;
  // another chat during the answer: the view stays there, the answer lands in its own chat
  await h.ask('AAA show formatting please');
  await h.fresh();
  assert.deepEqual(await h.users(), []);
  assert.deepEqual(await h.hist(), ['AAA show formatting please'], 'the question is stored before the answer is complete');
  await p.getByText('Still answering in "AAA').waitFor();
  await p.screenshot({ path: `${out}/01-still-answering.png`, caret: 'initial' });
  await p.locator('.live-chip').getByRole('button', { name: 'Open' }).click();
  await p.locator('.user-text').waitFor();
  assert.deepEqual(await h.users(), ['AAA show formatting please']);
  assert.ok((await p.locator('.msg.assistant .md').innerText()).length > 20, 'the partial answer is shown again');
  await h.fresh();
  await h.idle();
  await p.getByText('Answer ready in "AAA').waitFor();
  assert.deepEqual(await h.users(), [], 'the finished answer does not take over the screen');
  await p.locator('.hrow .hist').first().click();
  await p.getByRole('button', { name: 'Copy answer' }).waitFor();
  // timer and title set during the answer stay
  await h.fresh();
  await h.ask('BBB formatting');
  await setTtl(p, '1h'); // APP-look: Tools > Disappearing
  await p.locator('.hrow.cur .more').click(); await p.getByRole('menuitem', { name: 'Rename' }).click();
  await p.locator('.name-input').fill('renamed'); await p.keyboard.press('Enter');
  await h.idle(); await p.getByRole('button', { name: 'Copy answer' }).waitFor(); await p.waitForTimeout(300);
  assert.match(await p.locator('.tool-chip').filter({ hasText: 'Gone in' }).innerText(), /Gone in 1 hour/);
  assert.match(await p.locator('.hrow.cur').innerText(), /renamed[\s\S]*(m|h)/);
  // deleted during the answer: stays deleted
  await h.fresh();
  await h.ask('CCC formatting');
  await p.locator('.hrow.cur .more').click(); await p.getByRole('menuitem', { name: 'Delete' }).click();
  await h.idle(); await p.waitForTimeout(500);
  assert.deepEqual(await h.users(), []);
  assert.ok(!(await h.hist()).some((t) => t.startsWith('CCC')), 'a deleted chat came back');
  // an incognito chat left during the answer is gone, and its answer is stopped
  await tool(p, 'Incognito'); await closeTools(p); // APP-look: Incognito is a switch behind the plus
  await h.ask('DDD formatting');
  await h.fresh();
  await h.idle(); await p.waitForTimeout(300);
  assert.ok(!(await h.hist()).some((t) => t.startsWith('DDD')));
  assert.deepEqual(await h.users(), []);
  await noWarning(h);
  await h.ctx.close();
}

async function reload() {
  const h = await start({ width: 1100, height: 700 }); const { p } = h;
  await h.ask('EEE formatting');
  await p.reload(); // U-reopen: the same chat is open again
  await p.getByText('This message has no saved answer.').waitFor();
  await p.screenshot({ path: `${out}/02-ask-again.png`, caret: 'initial' });
  await p.getByRole('button', { name: 'Ask again' }).click();
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  assert.deepEqual(await h.users(), ['EEE formatting']);
  // unsent text: kept over a reload, gone once sent, never kept for incognito
  const box = async (want) => { await p.locator('.badge').waitFor(); await p.waitForTimeout(700); assert.equal(await h.box.inputValue(), want); };
  await h.box.fill('a long thought\nnot sent yet'); await p.waitForTimeout(900);
  await p.reload(); await box('a long thought\nnot sent yet');
  await p.locator('.send').click(); await h.idle(); await p.getByRole('button', { name: 'Copy answer' }).nth(1).waitFor();
  await p.reload(); await box('');
  await h.fresh();
  await h.box.fill('then incognito'); await p.waitForTimeout(900);
  await tool(p, 'Incognito'); await closeTools(p); await p.waitForTimeout(300);
  await p.reload(); await box('');
  await noWarning(h);
  await h.ctx.close();
}

async function grows() { // the message box grows with its text, also without CSS field-sizing
  const h = await start({ width: 390, height: 640 });
  const height = async () => (await h.box.boundingBox()).height;
  const one = await height();
  await h.box.fill('1\n2\n3\n4');
  assert.ok(await height() > one + 40, `four lines in ${await height()} px, one line ${one} px`);
  await h.box.fill('x\n'.repeat(60));
  // APP-look: the box grows to 40% of the screen (README, The box), then scrolls
  const cap = await h.p.evaluate(() => innerHeight * 0.4);
  assert.ok(await height() <= cap + 1, `60 lines in ${await height()} px, cap ${cap} px`);
  await h.box.fill('');
  assert.ok(Math.abs(await height() - one) <= 2);
  await noWarning(h);
  await h.ctx.close();
}

async function follow() {
  const h = await start({ width: 390, height: 640 }); const { p } = h;
  await h.ask('FFF show formatting please');
  await p.waitForFunction(() => { const m = document.querySelector('.msgs'); return m.scrollHeight - m.clientHeight > 150; }, null, { timeout: 20000 });
  let s = await h.scroll();
  assert.ok(s.end - s.top <= 24, `follows the answer (${JSON.stringify(s)})`);
  assert.equal(await p.locator('.to-end').count(), 0);
  await p.evaluate(() => { document.querySelector('.msgs').scrollTop -= 100; });
  await p.locator('.to-end').waitFor();
  const at = (await h.scroll()).top;
  await p.screenshot({ path: `${out}/03-to-latest-phone.png`, caret: 'initial' });
  await h.idle(); await p.getByRole('button', { name: 'Copy answer' }).waitFor(); await p.waitForTimeout(200);
  s = await h.scroll();
  assert.ok(Math.abs(s.top - at) <= 1, `the reader's place is kept, also at the end of the answer (${at} -> ${s.top})`);
  assert.ok(s.end - s.top > 24);
  await p.locator('.to-end').click();
  await p.locator('.to-end').waitFor({ state: 'detached' });
  s = await h.scroll();
  assert.ok(s.end - s.top <= 24);
  await noWarning(h);
  await h.ctx.close();
}

const noWarning = (h) => h.p.locator('.page-watch').count().then((n) => assert.equal(n, 0, 'the page watch warned about r0 itself'));
await Promise.all([chatActions(), reload(), follow(), grows()]); // separate browser contexts
console.log(JSON.stringify({ ok: true, browser: browserName, errors }));
await b.close();
if (errors.length) process.exit(1);
