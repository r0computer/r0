// E2E (demo stack, item 112): page watch. A normal session with chats, the checks panel, Settings and the lazy
// chunks raises no warning (no false alarm from r0's own rendering). Then, like an extension: a node added to <body>,
// a marker attribute inside the chat and a translated page each show the warning by the message box; the next
// answer's checks panel has a "This page" row with a warning; strict mode refuses to send with the page reason and
// no relay traffic. A fresh page whose <body> got an attribute before r0's code ran (document_start) is caught too.
// usage: node tests/browser/pagewatch.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [];
const r = {};

async function open(init) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(url);
  await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 });
  if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return p;
}
const answered = async (p, n) => { await p.locator('.msg.assistant').nth(n - 1).getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 }); await p.locator('.send:not(.stop)').waitFor(); };
const openChecks = async (p, n) => { const t = p.locator('.msg.assistant').nth(n - 1).locator('.vtoggle'); await t.click(); return p.locator('.msg.assistant').nth(n - 1).locator('.vpanel'); };

const p = await open();
let relay = 0;
p.on('request', (q) => { if (q.url().includes('/api/relay')) relay++; });
// 1. ordinary use: two answers (markdown + code), checks panel, Settings, How it works, Verify page (lazy chunks)
await p.locator('textarea').fill('Show me a table and some code, please');
await p.keyboard.press('Enter');
await answered(p, 1);
const panel1 = await openChecks(p, 1);
const row1 = panel1.locator('li', { hasText: 'This page' });
assert.match(await row1.innerText(), /Nothing outside r0 changed this page before this message was sent or while its answer arrived/);
assert.equal(await row1.getAttribute('class'), 'pass');
for (const h of ['#/how', '#/verify', '#/integrity', '#/status']) { await p.evaluate((x) => { location.hash = x; }, h); await p.waitForTimeout(1500); }
await p.evaluate(() => { location.hash = ''; });
await p.locator('textarea').waitFor({ state: 'visible', timeout: 5000 });
await p.waitForTimeout(500);
assert.equal(await p.locator('.page-watch').count(), 0, 'false alarm: ' + (await p.locator('.page-watch').innerText().catch(() => '')));
r.noFalseAlarm = 'ok';

// 2. an extension-like change: a panel added to <body>
await p.evaluate(() => { const d = document.createElement('div'); d.className = 'ai-sidebar'; document.body.appendChild(d); });
await p.locator('.page-watch').waitFor({ timeout: 5000 });
const w = await p.locator('.page-watch').innerText();
assert.match(w, /Something outside r0 changed this page \(an element <div> added to the page outside r0's app\)/);
assert.match(w, /browser extension/);
await p.locator('.page-watch').getByRole('button', { name: 'Details' }).click();
await p.screenshot({ path: `${out}/40-page-watch.png`, caret: 'initial' }); // Playwright hides the caret with an inline style otherwise, which the watch rightly reports
r.bodyNode = 'ok';
// a marker attribute inside the chat and a translated page
await p.evaluate(() => { document.querySelector('textarea').setAttribute('data-gramm', 'false'); document.documentElement.classList.add('translated-ltr'); });
await p.waitForTimeout(300);
const w2 = await p.locator('.page-watch').innerText();
assert.match(w2, /The page was translated/);
assert.match(w2, /data-gramm/);
r.attrTranslate = 'ok';

// 3. the next answer records it
const k = await p.locator('.msg.assistant').count(); // the hash routes above may come back to a new chat
await p.locator('textarea').fill('Second question');
await p.keyboard.press('Enter');
await answered(p, k + 1);
const panel2 = await openChecks(p, k + 1);
const row2 = panel2.locator('li', { hasText: 'This page' });
assert.equal(await row2.getAttribute('class'), 'warn');
assert.match(await row2.innerText(), /Something outside r0 changed this page before this message was sent.*and 2 more/s);
await p.screenshot({ path: `${out}/41-page-row.png` });
r.row = 'ok';

// 4. strict mode refuses with the page reason, before any relay traffic
await p.evaluate(() => localStorage.setItem('r0-strict', '1'));
const before = relay;
await p.locator('textarea').fill('Third question, strict');
await p.keyboard.press('Enter');
await p.getByText(/Strict mode: something outside r0 changed this page/).first().waitFor({ timeout: 20000 });
assert.equal(relay, before, 'strict mode sent relay traffic');
r.strict = 'ok';

// 4b. review 113: ordinary elements, text edits and removals inside the chat (no special tag) are caught too
for (const [name, fn] of [
  ['span', () => { const s = document.createElement('span'); s.textContent = 'saved'; document.querySelector('.msg.assistant').appendChild(s); }],
  ['text', () => { const w = document.createTreeWalker(document.querySelector('.msg.assistant'), NodeFilter.SHOW_TEXT); w.nextNode(); w.currentNode.data += ' (edited)'; }],
  ['remove', () => { document.querySelector('.msg.assistant .meta').remove(); }],
]) {
  const t = await open();
  await t.locator('textarea').fill('Hello');
  await t.keyboard.press('Enter');
  await answered(t, 1);
  await t.waitForTimeout(300);
  assert.equal(await t.locator('.page-watch').count(), 0, 'false alarm before ' + name);
  await t.evaluate(fn);
  await t.locator('.page-watch').waitFor({ timeout: 5000 });
  assert.match(await t.locator('.page-watch').innerText(), name === 'span' ? /<span> added inside the chat/ : name === 'text' ? /text changed inside the chat/ : /removed from the chat/);
  await t.context().close();
}
r.ordinary = 'ok';

// 5. a change made before r0's code ran (extension at document_start)
const q = await open(() => { document.addEventListener('DOMContentLoaded', () => {}, { once: true }); new MutationObserver((_, o) => { if (document.body) { document.body.setAttribute('data-gr-ext-installed', ''); o.disconnect(); } }).observe(document, { childList: true, subtree: true }); });
await q.locator('.page-watch').waitFor({ timeout: 5000 });
// U-pagewatch-names: a known extension is named, with the three fixes; the details still show the raw mark
assert.match(await q.locator('.page-watch').innerText(), /The extension Grammarly \(a writing assistant[^)]*\) changed this page\..*"On click".*private window/s);
await q.locator('.page-watch').getByRole('button', { name: 'Details' }).click();
await q.locator('.page-watch-list').waitFor();
assert.match(await q.locator('.page-watch').innerText(), /data-gr-ext-installed/);
r.docStart = 'ok';

// 6. review 116: r0's own <html> attribute removed before r0's code ran
const q2 = await open(() => { new MutationObserver((_, o) => { if (document.documentElement) { document.documentElement.removeAttribute('spellcheck'); o.disconnect(); } }).observe(document, { childList: true, subtree: true }); });
await q2.locator('.page-watch').waitFor({ timeout: 5000 });
await q2.getByRole('button', { name: 'Details' }).first().click();
assert.match(await q2.locator('.page-watch').innerText(), /spellcheck removed from <html>/);
r.htmlAttrRemoved = 'ok';

const own = errors.filter((e) => !/favicon|ERR_|Failed to load resource/.test(e));
assert.deepEqual(own, [], 'page errors');
console.log(JSON.stringify(r));
await b.close();
