// SA-zoom: every screen (account menu items found at run time, the launch planner and card, track, the info pages) at
// 200% browser text size (WCAG 1.4.4) on a 390 px phone and at the app's own "Larger" setting on a 320 px phone: no
// sideways page scroll, no control past the right edge, no button or heading cut off. Screenshots for review.
// usage: node tests/browser/zoomsweep.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { acctItem } from './_acct.mjs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-zoom'] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const bad = [];
const b = await chromium.launch();
const SKIP = /^(Lock now|Panic wipe|Keyboard shortcuts|Close|Back|Check it yourself|About r0)/;
async function open(tag, viewport, rootPx, setting) {
  const ip = `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
  const c = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': ip } });
  const p = await c.newPage(); p.setDefaultTimeout(20000);
  if (rootPx) { const s = await c.newCDPSession(p); await s.send('Page.enable'); await s.send('Page.setFontSizes', { fontSizes: { standard: rootPx, fixed: 13 } }); }
  if (setting) await p.addInitScript((v) => localStorage.setItem('r0-textsize', v), setting);
  await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
  const audit = async (name) => {
    await p.waitForTimeout(350);
    const r = await p.evaluate(() => {
      const vis = (e) => { const s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && e.getClientRects().length; };
      // inside a container that scrolls sideways on purpose (pill row, code blocks, tables) is fine
      const inScroller = (e) => { for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if ((o === 'auto' || o === 'scroll') && a.scrollWidth > a.clientWidth && !a.matches('.msgs') && a.scrollHeight <= a.clientHeight + 1) return true; } return false; };
      const over = document.documentElement.scrollWidth - innerWidth;
      const past = [...document.querySelectorAll('button, a, input, select, textarea, h1, h2, h3, label, .badge, .tag')].filter((e) => vis(e) && !inScroller(e) && !e.closest('.drawer:not(.open)')).filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && r.left < innerWidth; }).map((e) => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') || e.textContent || e.value || '').trim().slice(0, 40)}" right=${Math.round(e.getBoundingClientRect().right)}`);
      const cut = [...document.querySelectorAll('button, a, h1, h2, h3, .badge, .tag, label, .model-name')].filter((e) => vis(e) && !inScroller(e)).filter((e) => { const s = getComputedStyle(e); return e.clientWidth > 2 && e.scrollWidth > e.clientWidth + 1 && (s.overflow === 'hidden' || s.overflowX === 'hidden' || s.textOverflow === 'ellipsis') && !e.classList.contains('model-name'); }).map((e) => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 40)}" ${e.scrollWidth}>${e.clientWidth}`);
      // NIGHT-46a: a box that scrolls up and down (the message list) must not hide sideways overflow
      const side = [...document.querySelectorAll('*')].filter((e) => { const s = getComputedStyle(e); return ['auto', 'scroll'].includes(s.overflowY) && vis(e) && !e.closest('.drawer:not(.open)') && (e.matches('.msgs') || e.scrollHeight > e.clientHeight + 1) && e.scrollWidth > e.clientWidth + 1; }).map((e) => `<${e.tagName.toLowerCase()} class="${e.className}"> ${e.scrollWidth}>${e.clientWidth}`);
      return { over, past: past.slice(0, 6), cut: cut.slice(0, 6), side: side.slice(0, 4) };
    });
    await p.screenshot({ path: `${out}/${tag}-${name}.png`, caret: 'initial', fullPage: false });
    if (r.over > 0) bad.push(`${tag} ${name}: page scrolls sideways by ${r.over}px`);
    for (const x of r.past) bad.push(`${tag} ${name}: past the edge: ${x}`);
    for (const x of r.cut) bad.push(`${tag} ${name}: cut off: ${x}`);
    for (const x of r.side) bad.push(`${tag} ${name}: sideways overflow inside ${x}`);
  };
  return { p, c, audit };
}
async function sweep(tag, viewport, rootPx, setting) {
  const { p, c, audit } = await open(tag, viewport, rootPx, setting);
  await audit('chat-empty');
  await p.locator('textarea').fill('Show formatting: explain what an enclave is.'); await p.locator('.send').click();
  await p.locator('.msg.assistant').first().getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  await audit('chat-answer');
  await p.locator('.model-btn').click(); await audit('picker'); await p.keyboard.press('Escape');
  await p.locator('.badge').first().click(); await audit('verify-sheet'); await p.keyboard.press('Escape');
  await p.getByRole('button', { name: 'Menu', exact: true }).click(); await audit('drawer');
  await p.locator('.acct-row').click(); await audit('acct-menu');
  const items = (await p.locator('.acct-menu [role^="menuitem"]').allInnerTexts()).map((t) => t.trim().split('\n')[0]).filter((t) => t && !SKIP.test(t));
  // APP-look four fixes (2): the pages behind "Check it yourself" and "About r0" (each row's page is audited too)
  for (const row of ['Check it yourself', 'About r0']) {
    await p.locator('.acct-menu').getByRole('menuitem', { name: row }).click(); await audit('acct-' + row.split(' ')[0]);
    items.push(...(await p.locator('.acct-menu .acct-sub [role^="menuitem"]').allInnerTexts()).map((t) => t.trim()).filter((t) => t && !SKIP.test(t)));
    await p.locator('.acct-menu').getByRole('menuitem', { name: 'Back' }).click();
  }
  await p.keyboard.press('Escape');
  for (const it of items) {
    await p.evaluate(() => { location.hash = '#/'; }).catch(() => {}); await p.keyboard.press('Escape'); await p.waitForTimeout(300); await p.locator('.model-name').waitFor();
    try { await acctItem(p, new RegExp('^' + it.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))); } catch (e) { bad.push(`${tag}: could not open menu item ${it}: ${e.message.split('\n')[0]}`); continue; }
    await audit('menu-' + it.replace(/[^a-z0-9]+/gi, '_').slice(0, 24));
  }
  for (const h of ['how', 'verify', 'integrity', 'status', 'intro', 'launch', 'lc/sample', 'track']) {
    await p.evaluate((h) => { location.hash = '#/' + h; }, h); await p.waitForTimeout(1500); await audit('route-' + h.replace('/', '_'));
  }
  // launch planner steps
  await p.evaluate(() => { location.hash = '#/launch'; }); await p.getByRole('button', { name: 'Plan a token' }).click(); await audit('launch-idea');
  await p.locator('#lc-idea').fill('A token for a neighbourhood book club that buys books for the local library.');
  await p.getByRole('button', { name: 'Suggest a plan' }).click();
  await p.locator('.lc-tile').first().waitFor({ timeout: 60000 }); await audit('launch-tiles');
  await p.locator('.lc-tile').nth(4).getByRole('button', { name: 'Change it' }).click().catch(() => {}); await audit('launch-change');
  await c.close();
}
try {
  await sweep('z200-390', { width: 390, height: 844 }, 32);
  await sweep('larger-320', { width: 320, height: 568 }, 0, '130');
} finally { await b.close(); }
console.log(JSON.stringify({ ok: !bad.length, bad }, null, 1));
process.exit(bad.length ? 1 : 0);
