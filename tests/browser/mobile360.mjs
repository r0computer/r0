// U2 (demo stack): every main screen at 360 px wide: no sideways overflow of the page, and the answer's status row
// keeps each item on one line. Screenshots for review.
// usage: node tests/browser/mobile360.mjs <app url> <out dir>   (R0_W=320 for the narrowest phones; default 360)
import { moreAction } from './_look.mjs';
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { acctItem } from './_acct.mjs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-m360'] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const bad = [];
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: Number(process.env.R0_W || 360), height: 740 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.9.${1 + Math.floor(Math.random() * 254)}` } });
await p.goto(url);
await p.screenshot({ path: `${out}/00-intro.png`, caret: 'initial' });
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.screenshot({ path: `${out}/01-setup.png`, caret: 'initial' });
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private/).first().waitFor({ timeout: 30000 });
const audit = async (name) => {
  await p.waitForTimeout(400);
  const r = await p.evaluate(() => {
    const over = document.documentElement.scrollWidth > innerWidth + 1;
    const clipped = [...document.querySelectorAll('button, .badge, .tag, .hw, a, h1, h2, h3, .model-name')].filter((e) => {
      const s = getComputedStyle(e); if (s.display === 'none' || !e.offsetParent) return false;
      return e.scrollWidth > e.clientWidth + 1 && (s.overflow === 'hidden' || s.textOverflow === 'ellipsis' || s.whiteSpace === 'nowrap');
    }).map((e) => (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 40));
    const wide = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > innerWidth + 2 && getComputedStyle(e).position !== 'fixed'; }).slice(0, 5).map((e) => e.tagName + '.' + e.className.toString().slice(0, 30));
    return { over, clipped, wide };
  });
  await p.screenshot({ path: `${out}/${name}.png`, caret: 'initial' });
  if (r.over) bad.push(name + ': page scrolls sideways');
  // APP-look: the status row is the answer's row (Receipt, copy, again, more), 44 px controls: an item wraps when it is
  // taller than one 44 px line, or when the row breaks onto a second line
  const meta = await p.locator('.answer-row').evaluateAll((rows) => rows.flatMap((r) => { const k = [...r.children].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height > 0); const top = Math.min(...k.map((e) => e.getBoundingClientRect().top)); return k.filter((e) => e.getBoundingClientRect().height > 50 || e.getBoundingClientRect().top - top > 4).map((e) => e.textContent || e.getAttribute('aria-label')); }));
  if (meta.length) bad.push(name + ': status row item wraps: ' + meta);
};
await audit('10-chat-empty');
await p.locator('textarea').fill('hello'); await p.locator('.send').click();
await p.locator('.msg.assistant').first().getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
await audit('11-chat-answer');
await moreAction(p, /^Share/); // APP-look: Share is in the answer's More menu
await p.locator('.sheet[aria-label="Share answer"]').waitFor(); await audit('11b-share-sheet'); await p.keyboard.press('Escape');
await p.locator('.model-btn').click(); await audit('12-picker'); await p.keyboard.press('Escape');
await p.locator('.badge').first().click(); await audit('13-verify-sheet'); await p.keyboard.press('Escape');
for (const [label, name] of [['Account', '14-account'], ['Credits', '15-credits'], ['Settings', '16-settings']]) {
  await p.getByRole('button', { name: 'Menu', exact: true }).click(); await audit(name.replace(/-\w+$/, '-menu'));
  await p.locator('.acct-row').click(); await audit(name.replace(/-\w+$/, '-acctmenu'));
  await acctItem(p, new RegExp('^' + label)); await audit(name); await p.keyboard.press('Escape');
}
for (const h of ['how', 'verify', 'integrity', 'status', 'intro']) { await p.goto(url + '#/' + h); await audit('20-' + h); }
await b.close();
console.log(JSON.stringify({ ok: !bad.length, bad }));
process.exit(bad.length ? 1 : 0);
