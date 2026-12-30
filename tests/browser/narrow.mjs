// NIGHT-1ad (demo stack): the smallest phone screens. At 280 CSS px (a folded Galaxy Z Fold's outer screen) and 320 px
// (small phones, iPhones with Display Zoom) nothing sticks out sideways: on the intro, the first screen, an answer with a
// table, the Settings, Account and Credits sheets and the pages of the menu. Rows that scroll sideways by design (the
// chat options, code blocks, tables) may hold more than fits; text cut off by a container that hides it may not.
// Usage: node tests/browser/narrow.mjs <appUrl>   (R0_BROWSER=webkit R0_DEVICE=iphone too)
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import { acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const iphone = process.env.R0_DEVICE === 'iphone';
const b = await chromium.launch();
const problems = [];
const opened = { rows: 0, pageRows: 0 };

async function sideways(p) {
  return p.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`the page is ${document.documentElement.scrollWidth} px wide`);
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('.drawer:not(.open), .sr-only, svg')) continue;
      const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden' || s.position === 'fixed' && s.opacity === '0') continue;
      const rc = el.getBoundingClientRect(); if (rc.width < 1 || rc.height < 1) continue;
      let box = null;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o !== 'visible') { box = { el: a, o }; break; } }
      if (box && (box.o === 'auto' || box.o === 'scroll')) continue; // scrolls sideways by design
      const edge = box ? box.el.getBoundingClientRect() : { left: 0, right: innerWidth };
      if (rc.right <= edge.right + 1 && rc.left >= edge.left - 1) continue;
      if (s.textOverflow === 'ellipsis' || (box && getComputedStyle(box.el).textOverflow === 'ellipsis')) continue; // shortened on purpose, with …
      if (el.children.length && [...el.children].some((c) => c.getBoundingClientRect().right > edge.right + 1)) continue; // the innermost one is named
      out.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40)}" at ${Math.round(rc.left)}-${Math.round(rc.right)} px${box ? ` (cut off by ${box.el.tagName.toLowerCase()}.${String(box.el.className).trim().split(/\s+/)[0]})` : ''}`);
    }
    return [...new Set(out)].slice(0, 10);
  });
}

for (const width of [280, 320]) {
  const ctx = await b.newContext({ viewport: { width, height: 640 }, hasTouch: true, isMobile: browserName === 'chromium', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  const check = async (where) => { for (const x of await sideways(p)) problems.push(`${width} px, ${where}: ${x}`); };
  await p.goto(url);
  await p.getByText('Skip intro').waitFor(); await check('intro');
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  const box = p.getByRole('textbox', { name: 'Message' });
  await box.waitFor(); await p.waitForTimeout(800); await check('first screen');
  await box.fill('table test'); await box.press('Control+Enter');
  await p.locator('.md table').first().waitFor(); await p.waitForTimeout(500); await check('answer with a table');
  // APP-look: Settings, Account and Credits show rows; today's sections are one tap deeper, so every row's page is
  // checked too (rows that act at once, like Delete all chats, have no page and are left alone)
  for (const [item, heading] of [['Settings', 'Settings'], ['Account', 'Account'], [/^Credits/, 'Credits']]) {
    await acctItem(p, item);
    const d = p.locator('[role=dialog]').last();
    await d.getByRole('heading', { name: heading, exact: true }).waitFor();
    await p.waitForTimeout(600); await check(`${item} sheet`.replace(/[/^]/g, ''));
    const rows = d.locator('.srow-name, button.srow:has(svg)');
    const n = await rows.count();
    for (let i = 0; i < n; i++) {
      const name = (await rows.nth(i).innerText()).split('\n')[0].trim();
      await rows.nth(i).click(); await d.locator('.spage').first().waitFor();
      opened.rows++;
      await p.waitForTimeout(400); await check(`${item} > ${name}`.replace(/[/^]/g, ''));
      await d.getByRole('button', { name: 'Back', exact: true }).click(); await d.getByRole('heading', { name: heading, exact: true }).waitFor();
    }
    await p.keyboard.press('Escape'); await p.locator('[role=dialog]').waitFor({ state: 'detached' }).catch(() => {});
  }
  // APP-look: the pages of the menu show rows; each row opens a sheet with today's words, checked one by one
  for (const page of ['Path of a message', 'How it works', 'Verify a receipt', 'Verify this app', 'Status']) {
    await acctItem(p, page); await p.waitForTimeout(1200); await check(`${page} page`);
    const prow = p.locator('.page-rows').getByRole('button');
    const n = await prow.count();
    for (let i = 0; i < n; i++) {
      const name = (await prow.nth(i).innerText()).split('\n')[0].trim();
      await prow.nth(i).click(); await p.getByRole('dialog').last().waitFor();
      opened.pageRows++;
      await p.waitForTimeout(500); await check(`${page} > ${name}`);
      await p.getByRole('dialog').last().getByRole('button', { name: 'Close' }).click();
      await p.getByRole('dialog').waitFor({ state: 'detached' });
    }
    await p.goto(url + '#/'); await box.waitFor();
  }
  assert.deepEqual(errors, [], `page errors at ${width} px`);
  await ctx.close();
}
await b.close();
assert.deepEqual(problems, [], 'things stick out sideways');
assert.ok(opened.rows > 20 && opened.pageRows > 5, `too few rows opened: ${JSON.stringify(opened)}`);
console.log(JSON.stringify(opened));
console.log(`narrow: all passed (${browserName}${iphone ? ', iphone' : ''})`);
