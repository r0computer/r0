// E2E (demo stack), U-markdown + U-attach + U-ime: an answer laid out as models write it (code in numbered steps, deep and
// task lists, bracketed links, <br> in a table) is shown and copied exactly; of several dropped files the rest are named;
// the Enter that confirms a word in Safari's input method does not send.
// Usage: node tests/browser/layout.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/';
const out = process.argv[3] ?? '/tmp/r0-layout';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
async function run(name, viewport) {
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.addInitScript(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); }, readText: async () => window.__copied.at(-1) ?? '' } }); });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const box = p.locator('.composer textarea');

  await box.fill('layout test');
  await box.evaluate((el) => { const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); Object.defineProperty(e, 'keyCode', { value: 229 }); el.dispatchEvent(e); });
  await p.waitForTimeout(300);
  assert.equal(await box.inputValue(), 'layout test', 'confirming a word keeps the text in the box');
  assert.equal(await p.locator('.msg.user').count(), 0);
  await box.press('Enter');
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });

  const CODE = 'import os\n\n\ndef f(x):\n    if x:\n        return 1';
  const r = await p.evaluate(() => {
    const md = document.querySelector('.msg.assistant .md');
    const deepest = Math.max(...[...md.querySelectorAll('li')].map((li) => { let n = 0, e = li; while ((e = e.parentElement) && e !== md) if (/^[OU]L$/.test(e.tagName)) n++; return n; }));
    return { code: [...md.querySelectorAll('pre')].map((e) => e.textContent), deepest, steps: md.querySelector('ol').children.length,
      tasks: [...md.querySelectorAll('.task-box')].map((e) => e.getAttribute('aria-label')), bullets: [...md.querySelectorAll('li.task')].map((e) => getComputedStyle(e).listStyleType),
      href: md.querySelector('a').getAttribute('href'), both: md.querySelector('strong em')?.textContent, sub: md.querySelector('sub')?.textContent,
      cells: [...md.querySelectorAll('td')].map((e) => e.innerText), hr: md.querySelectorAll('hr').length,
      page: document.documentElement.scrollWidth - innerWidth, clipped: [...md.querySelectorAll('.task-box')].some((e) => e.getBoundingClientRect().left < md.getBoundingClientRect().left) };
  });
  assert.deepEqual(r.code, [CODE]);
  assert.equal(r.deepest, 4); assert.equal(r.steps, 2);
  assert.deepEqual(r.tasks, ['Done:', 'To do:']); assert.deepEqual(r.bullets, ['none', 'none']);
  assert.equal(r.href, 'https://en.wikipedia.org/wiki/Mercury_(planet)'); assert.equal(r.both, 'really'); assert.equal(r.sub, '2');
  assert.deepEqual(r.cells, ['a|b', 'one\ntwo']); assert.equal(r.hr, 1);
  assert.ok(r.page <= 0 && !r.clipped, JSON.stringify(r));
  await p.getByRole('button', { name: 'Copy python code' }).click();
  await p.waitForFunction(() => window.__copied.length > 0);
  assert.equal(await p.evaluate(() => window.__copied.at(-1)), CODE, 'the copied code is exact');
  assert.equal(await p.locator('.page-watch').count(), 0, 'no page watch warning');
  await p.evaluate(() => document.querySelector('.msg.assistant').scrollIntoView());
  await p.screenshot({ path: `${out}/layout-${name}.png`, caret: 'initial' });

  // U-date: the request names the day of this device
  await box.fill('date test'); await box.press('Enter');
  const day = await p.evaluate(() => { const d = new Date(); return `${d.toLocaleDateString('en-GB', { weekday: 'long' })}, ${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'long' })} ${d.getFullYear()}`; });
  await p.locator('.msg.assistant').nth(1).getByText(`The request says: Today is ${day}.`).waitFor({ timeout: 40000 });

  // several files at once: five documents are attached, the others are named (more in manyfiles.mjs)
  await p.evaluate(() => {
    const d = new DataTransfer(); for (const n of ['one.txt', 'two.txt', 'three.md', 'four.txt', 'five.txt', 'six.txt', 'seven.md']) d.items.add(new File([`text of ${n}`], n, { type: 'text/plain' }));
    document.querySelector('.composer').dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true }));
  });
  await p.locator('.doc-chip', { hasText: 'five.txt' }).waitFor();
  await p.locator('.toast').waitFor();
  assert.match(await p.locator('.toast').innerText(), /Not attached: six\.txt, seven\.md\./);
  for (const n of ['two.txt', 'three.md', 'four.txt', 'five.txt']) await p.getByRole('button', { name: `Remove document ${n}` }).click();
  // U-docturn: a document with a later message reaches a model that refuses system messages after the first
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
  await box.fill('about this file'); await box.press('Enter');
  await p.locator('.msg.assistant').nth(2).getByText(/Your message had 3 words and an attached document/).waitFor({ timeout: 15000 }).catch(async (e) => { console.log(name, await p.evaluate(() => ({ box: document.querySelector('.composer textarea').value, composer: document.querySelector('.composer').innerText, toast: document.querySelector('.toast')?.innerText, last: [...document.querySelectorAll('.msg')].slice(-3).map((e) => e.innerText.slice(0, 400)) }))); throw e; });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
  // U-dropped: an answer that broke off keeps its text and offers to go on
  await box.fill('#drop'); await box.press('Enter');
  const broken = p.locator('.msg.assistant').nth(3);
  await broken.locator('.error').getByText('The part above is kept.').waitFor({ timeout: 40000 });
  assert.match(await broken.locator('.md').innerText(), /This is demo mode/);
  await broken.getByRole('button', { name: 'Continue' }).click();
  await p.locator('.msg.assistant').nth(4).getByText(/Your message had 5 words/).waitFor({ timeout: 40000 });
  await ctx.close();
}
await Promise.all([run('desktop', { width: 1100, height: 900 }), run('phone', { width: 390, height: 780 })]);
console.log(JSON.stringify({ ok: true, browser: browserName, errors }));
await b.close();
if (errors.length) process.exit(1);
