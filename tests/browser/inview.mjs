// APP-rest point 7: every window, menu and list lies in view and is not cut. The cut model list (four fixes (1)) passed
// the other browser tests because Playwright's click scrolls a hidden box; this test does not click blindly: for each
// open window it checks that the box is inside the browser window and that a grid of points inside it hits the box
// itself (nothing clips or covers it), at 390, 768, 1024 and 1440 px.
// Plain demo stack. usage: node tests/browser/inview.mjs <app url> <out dir>   (R0_BROWSER=webkit as usual)
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
import { openTools, answerMore } from './_look.mjs';

const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-inview';
fs.mkdirSync(out, { recursive: true });
const bad = [], seen = [];
const b = await chromium.launch();

/** The topmost open window: the last dialog, menu, list or side column in the page. */
const WINDOW = '[role=dialog], [role=menu], .picker-pop, .tools, aside.receipt-col, .sel-pop';
async function check(p, w, name) {
  await p.waitForTimeout(350); // sheets slide in
  const r = await p.evaluate((sel) => {
    const els = [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
    const el = els.at(-1); if (!el) return { none: true };
    const a = el.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = innerHeight;
    // the part of the box that should be visible: a box taller than the window must scroll inside, not run off
    const miss = [];
    for (const fx of [0.06, 0.5, 0.94]) for (const fy of [0.04, 0.5, 0.96]) {
      const x = a.left + a.width * fx, y = a.top + a.height * fy;
      if (x < 0 || y < 0 || x > vw || y > vh) { miss.push(`${Math.round(x)},${Math.round(y)} outside the window`); continue; }
      const t = document.elementFromPoint(x, y);
      if (!t || !el.contains(t)) miss.push(`${Math.round(x)},${Math.round(y)} -> ${t ? (t.className || t.tagName) : 'nothing'}`);
    }
    const label = el.getAttribute('aria-label') || el.querySelector('h2, .sheet-title, .picker-title, .acct-title')?.textContent || el.className;
    return { label: String(label).trim().slice(0, 40), box: [a.left, a.top, a.right, a.bottom].map(Math.round), vw, vh, miss,
      inside: a.left >= -0.5 && a.top >= -0.5 && a.right <= vw + 0.5 && a.bottom <= vh + 0.5 };
  }, WINDOW);
  const tag = `${w}px ${name}`;
  seen.push(tag);
  if (r.none) { bad.push(`${tag}: no window open`); return; }
  if (!r.inside) bad.push(`${tag} (${r.label}): runs out of the window ${JSON.stringify(r.box)} in ${r.vw}x${r.vh}`);
  if (r.miss.length) bad.push(`${tag} (${r.label}): cut or covered at ${r.miss.slice(0, 4).join('; ')}`);
  await p.screenshot({ path: `${out}/${browserName}-${w}-${name.replace(/[^a-z0-9]+/gi, '-')}.png`, caret: 'initial' }).catch(() => {});
}
const esc = async (p, n = 3) => { for (let i = 0; i < n && await p.locator(WINDOW).count(); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(150); } };

try {
  for (const w of [390, 768, 1024, 1440]) {
    const phone = w < 600;
    const ctx = await b.newContext({ viewport: { width: w, height: phone ? 844 : w === 768 ? 1024 : 800 }, hasTouch: phone, isMobile: phone, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
    const p = await ctx.newPage(); p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => bad.push(`${w}: pageerror ${e}`));
    await p.goto(url);
    await p.getByText('Skip intro').click();
    await p.getByText('Start without a lock').click();
    await p.locator('.model-btn').waitFor({ timeout: 30000 });
    await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 }).catch(() => {});
    // the live top bar clips; the demo badge lets it show (see pickdesk.mjs)
    await p.evaluate(() => document.querySelector('.top-mid')?.style.setProperty('overflow', 'hidden', 'important'));

    await p.locator('.model-btn').click(); await p.locator('.picker-list').waitFor(); await check(p, w, 'model list'); await esc(p);
    await openTools(p); await check(p, w, 'plus'); await esc(p);
    if (phone) await p.getByRole('button', { name: 'Menu', exact: true }).click();
    await p.locator('.acct-row').click(); await p.locator('.acct-menu').waitFor(); await check(p, w, 'account menu');
    for (const row of ['Check it yourself', 'About r0']) {
      await p.locator('.acct-menu').getByRole('menuitem', { name: row }).click(); await p.locator('.acct-sub').waitFor(); await check(p, w, 'account menu ' + row);
      await p.locator('.acct-menu').getByRole('menuitem', { name: 'Back' }).click();
    }
    await esc(p);
    for (const s of ['Account', 'Settings']) {
      await acctItem(p, s); await p.getByRole('dialog', { name: s }).waitFor(); await check(p, w, s);
      const rows = p.getByRole('dialog', { name: s }).locator('button.srow');
      if (await rows.count()) { await rows.first().click(); await check(p, w, s + ' first row'); }
      await esc(p);
    }
    await acctItem(p, /^Credits/); await p.getByRole('dialog', { name: 'Credits' }).waitFor(); await check(p, w, 'Credits'); await esc(p);
    // a chat: the answer's More menu, the receipt, See how
    await p.locator('textarea').fill('Hello'); await p.keyboard.press('Control+Enter');
    await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
    await answerMore(p); await check(p, w, 'answer more'); await esc(p);
    await p.locator('.badge, .mini-line, .line-btn').first().click(); await check(p, w, 'see how'); await esc(p);
    // the pages behind the menu and each of their rows
    for (const [hash, name] of [['#/how', 'How it works'], ['#/verify', 'Verify a receipt'], ['#/integrity', 'Verify this app'], ['#/status', 'Status']]) {
      await p.evaluate((h) => { location.hash = h; }, hash); await p.locator('.page h1').waitFor(); await p.waitForTimeout(400);
      const n = await p.locator('.page-rows .srow').count();
      if (!n) bad.push(`${w}px ${name}: no rows`);
      for (let i = 0; i < n; i++) {
        await p.locator('.page-rows .srow').nth(i).click(); await p.getByRole('dialog').last().waitFor();
        await check(p, w, `${name} row ${i + 1}`); await esc(p, 1);
      }
      if (hash === '#/status' && await p.locator('.sline').count()) { await p.locator('.sline').first().click(); await check(p, w, 'Status card'); await esc(p, 1); }
    }
    await p.evaluate(() => { location.hash = '#/'; });
    await ctx.close();
  }
  console.log(JSON.stringify({ ok: !bad.length, checked: seen.length, bad }, null, 1));
} finally { await b.close(); }
process.exit(bad.length ? 1 : 0);
