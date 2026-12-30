// E2E (demo stack), U-print: printing a chat (Ctrl+P, or "Print or save as PDF" in a chat's menu) gives the whole
// conversation on white paper over as many pages as it needs. Before, the message list was a scroll box, so only the
// part on screen was printed, together with the side list, the model bar and the message box, on black.
// Chromium (desktop + phone): a real PDF is made with page.pdf() and read back with pdfjs (page count, text).
// WebKit (R0_BROWSER=webkit R0_DEVICE=iphone): page.pdf() is Chromium-only, so the print layout is checked with
// emulateMedia('print'). Both: the menu item opens the chosen chat first, then calls print().
// Usage: node tests/browser/print.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-print';
fs.mkdirSync(out, { recursive: true });
const webkit = browserName === 'webkit';
const b = await chromium.launch();
const errors = [];

async function pdfText(file) {
  const d = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= d.numPages; i++) pages.push((await (await d.getPage(i)).getTextContent()).items.map((x) => x.str).join(' ').replace(/\s+/g, ' '));
  return pages;
}

async function ask(p, q) {
  const n = await p.locator('.msg.assistant').count();
  await p.locator('.composer textarea').fill(q);
  await p.locator('.send').click();
  await p.waitForFunction((n) => document.querySelectorAll('.msg.assistant .mverify').length > n, n, { timeout: 60000 });
}

async function run(name, viewport) {
  const ctx = await b.newContext({ ...(viewport ? { viewport } : {}), extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  // print() would open a native dialog: record the call and what the page shows at that moment instead
  await ctx.addInitScript(() => { window.__printed = []; window.print = () => { window.__printed.push([...document.querySelectorAll('.user-text')].map((e) => e.textContent)); }; });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });

  // chat A: short; chat B: long enough for several pages, with a table, code, maths and an RTL answer
  await ask(p, 'Alpha chat question');
  await p.locator('.drawer .new-row').filter({ hasText: 'New chat' }).evaluate((e) => e.click()); // APP-look: New chat is a row
  const FIRST = 'table test with a wide table';
  await ask(p, FIRST);
  for (const q of ['layout test', 'math test', 'rtl test مرحبا', 'One more question at the end']) await ask(p, q);
  const LAST = 'One more question at the end';

  // print layout: only the chat, every message laid out (not clipped by a scroll box), light colours
  await p.emulateMedia({ media: 'print' });
  const lay = await p.evaluate(() => {
    const vis = (s) => [...document.querySelectorAll(s)].some((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
    const msgs = document.querySelector('.msgs'), cs = getComputedStyle(msgs);
    const shownButtons = [...document.querySelectorAll('.msgs button')].filter((e) => e.getClientRects().length).map((e) => e.className);
    const pre = document.querySelector('.md pre');
    return {
      drawer: vis('.drawer'), top: vis('.top'), composer: vis('.composer'), head: vis('.print-head'),
      headText: (document.querySelector('.print-title') ? getComputedStyle(document.querySelector('.print-title'), '::before').content : '') + (document.querySelector('.print-head')?.textContent ?? ''),
      overflow: cs.overflowY, clipped: msgs.scrollHeight - msgs.clientHeight,
      shownButtons, pre: pre && getComputedStyle(pre).whiteSpace,
      bg: getComputedStyle(document.body).backgroundColor, fg: getComputedStyle(document.querySelector('.md p')).color,
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      // APP-look: the check pill is gone from the answer row; each answer's check result is printed as plain text (.print-state)
      checkText: [...document.querySelectorAll('.print-state')].filter((e) => e.getClientRects().length).map((e) => e.innerText.trim()).at(-1),
    };
  });
  assert.equal(lay.drawer, false, `${name}: side list not printed`);
  assert.equal(lay.top, false, `${name}: model bar not printed`);
  assert.equal(lay.composer, false, `${name}: message box not printed`);
  assert.equal(lay.head, true, `${name}: the chat's title is printed`);
  assert.match(lay.headText, /table test with a wide table/, `${name}: heading names the chat`);
  assert.match(lay.headText, /not encrypted/, `${name}: heading says the copy is not encrypted`);
  assert.equal(lay.overflow, 'visible', `${name}: message list is not a scroll box on paper`);
  assert.ok(lay.clipped <= 1, `${name}: nothing hidden inside the list (${lay.clipped}px)`);
  assert.ok(lay.shownButtons.every((c) => /\bvtoggle\b/.test(c)), `${name}: no buttons except the check line: ${lay.shownButtons}`);
  assert.equal(lay.pre, 'pre-wrap', `${name}: long code lines wrap`);
  assert.equal(lay.bg, 'rgb(255, 255, 255)', `${name}: white paper`);
  assert.match(lay.fg, /^rgb\((1[0-9]|[0-9]), /, `${name}: dark text (${lay.fg})`);
  assert.ok(lay.wide <= 1, `${name}: nothing wider than the paper (${lay.wide}px)`);
  assert.ok(lay.checkText && !/Show checks/.test(lay.checkText), `${name}: check result as plain text (${lay.checkText})`);
  await p.screenshot({ path: `${out}/${name}-print.png`, fullPage: true, caret: 'initial' });
  await p.emulateMedia({ media: null }); // back to normal: page.pdf() then prints with print styles (with 'screen' it would not)

  if (!webkit) {
    const file = `${out}/${name}.pdf`;
    await p.pdf({ path: file, format: 'A4' });
    const pages = await pdfText(file), all = pages.join(' ');
    fs.writeFileSync(`${out}/${name}-pdf.txt`, pages.map((t, i) => `--- page ${i + 1}\n${t}`).join('\n'));
    assert.ok(pages.length >= 3, `${name}: the chat runs over several pages (${pages.length})`);
    assert.ok(all.includes(FIRST) && all.includes(LAST), `${name}: first and last question both printed`);
    assert.ok(pages[0].includes('Printed from r0'), `${name}: heading on page 1`);
    for (const no of ['Search on this device', 'New folder', 'Regenerate', 'Show checks', 'Message', 'Incognito', 'Disappearing']) assert.ok(!all.includes(no), `${name}: "${no}" not printed`);
    assert.ok(!all.includes('Alpha chat question'), `${name}: the other chat is not printed`);
    assert.ok(/Demo mode: not private/.test(all), `${name}: each answer's check result printed`);
  }

  // the menu item on the other chat opens it, then prints it
  // on a phone the chat list is a drawer behind the Menu button (closed, its rows are off screen but still "visible")
  const rowMenu = async () => {
    const m = p.getByRole('button', { name: 'Menu', exact: true });
    if (await m.isVisible()) { await m.click(); await p.locator('.drawer.open').waitFor(); }
    await p.getByRole('button', { name: 'Options for Alpha chat question' }).click();
  };
  await rowMenu();
  await p.getByRole('menuitem', { name: /Print or save as PDF \(not encrypted\)/ }).click();
  await p.waitForFunction(() => window.__printed.length === 1);
  const printed = await p.evaluate(() => window.__printed[0]);
  assert.deepEqual(printed, ['Alpha chat question'], `${name}: the chosen chat was open when print() ran (${printed})`);
  assert.equal(await p.locator('.drawer.open').count(), 0, `${name}: phone drawer closed before printing`);
  // and on the chat already open
  await rowMenu();
  await p.getByRole('menuitem', { name: /Print or save as PDF/ }).click();
  await p.waitForFunction(() => window.__printed.length === 2);
  await ctx.close();
}

await run(`${browserName}-desktop`, webkit && process.env.R0_DEVICE === 'iphone' ? undefined : { width: 1280, height: 800 });
if (!webkit) await run('chromium-phone', { width: 390, height: 780 });
await b.close();
const real = errors.filter((e) => !/Failed to load resource.*429/.test(e));
if (real.length) { console.error(real.join('\n')); process.exit(1); }
console.log(JSON.stringify({ ok: true, browser: browserName, out }));
