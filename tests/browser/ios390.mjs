// U-ios (demo stack): phone at 390x844 (touch, mobile viewport), keyboard closed and open (viewport 390x508).
// Checks on every main screen: (1) every visible input, textarea and select has a font size of at least 16px (iOS Safari
// zooms the page into any smaller field when it gets focus); (2) the viewport meta never disables zoom; (3) the page
// never scrolls sideways and nothing in the normal flow starts left of the screen (the "left side cut off" report).
// usage: node tests/browser/ios390.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { acctItem } from './_acct.mjs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-ios390'] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const bad = [];
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  extraHTTPHeaders: { 'x-forwarded-for': `198.18.10.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
await p.goto(url);
const vp = await p.locator('meta[name=viewport]').getAttribute('content');
if (/maximum-scale|user-scalable\s*=\s*(no|0)/i.test(vp ?? '')) bad.push('viewport meta disables zoom: ' + vp);
const audit = async (name) => {
  await p.waitForTimeout(350);
  const r = await p.evaluate(() => {
    const shown = (e) => { const s = getComputedStyle(e); return s.display !== 'none' && s.visibility !== 'hidden' && e.getClientRects().length > 0; };
    const small = [...document.querySelectorAll('input, textarea, select')].filter((e) => shown(e) && !['checkbox', 'radio', 'range', 'file', 'hidden', 'color'].includes(e.type))
      .filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => `${e.tagName.toLowerCase()}${e.className ? '.' + String(e.className).split(' ')[0] : ''} ${getComputedStyle(e).fontSize}`);
    const over = document.documentElement.scrollWidth > innerWidth + 1 || document.body.scrollWidth > innerWidth + 1;
    const inFlow = (e) => { for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); if (s.position === 'fixed' || s.transform !== 'none' && x.closest('.drawer')) return false; } return true; };
    const off = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.left < -1 || r.right > innerWidth + 1) && inFlow(e) && !e.closest('.table-wrap, pre, .ttl, .stable, [data-scroll-x]'); })
      .slice(0, 5).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 30)} ${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)}`);
    return { small, over, off, sx: scrollX };
  });
  await p.screenshot({ path: `${out}/${name}.png`, caret: 'initial' });
  if (r.small.length) bad.push(`${name}: fields under 16px: ${r.small.join(', ')}`);
  if (r.over || r.sx) bad.push(`${name}: page scrolls sideways`);
  if (r.off.length) bad.push(`${name}: outside the screen: ${r.off.join('; ')}`);
};
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 });
await audit('00-intro');
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await audit('01-setup');
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private/).first().waitFor({ timeout: 30000 });
await audit('10-chat');
// keyboard open: the visible area shrinks to about 508 px; focus the message box as a tap would
await p.locator('textarea').tap(); await p.setViewportSize({ width: 390, height: 508 });
await audit('11-chat-keyboard');
await p.locator('textarea').fill('hello, a long message with a long word: ' + 'x'.repeat(120)); await p.locator('.send').click();
await p.locator('.msg.assistant').first().getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
await audit('12-answer-keyboard');
await p.setViewportSize({ width: 390, height: 844 });
await audit('13-answer');
await p.locator('.model-btn').click(); await audit('14-picker'); await p.keyboard.press('Escape');
for (const [label, name] of [['Account', '20-account'], ['Credits', '21-credits'], ['Settings', '22-settings'], ['Search', '23-search']]) {
  await p.getByRole('button', { name: 'Menu', exact: true }).click(); await audit(name + '-menu');
  if (label === 'Search') { await p.keyboard.press('Escape'); continue; } // search is the box in the side menu itself
  await p.locator('.acct-row').click(); await audit(name + '-acctmenu'); // U-acctmenu: the links live in the account menu
  await acctItem(p, new RegExp('^' + label)); await audit(name); await p.keyboard.press('Escape');
}
for (const h of ['how', 'verify', 'integrity', 'status', 'intro']) { await p.goto(url + '#/' + h); await audit('30-' + h); }
await b.close();
console.log(JSON.stringify({ ok: !bad.length, bad }));
process.exit(bad.length ? 1 : 0);
