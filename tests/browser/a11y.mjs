// Accessibility + layout audit (demo stack) on every screen at 360px, 390px and desktop width.
// Checks: accessible names, html lang, one h1, labelled modal dialogs, unique ids, no positive tabindex,
// no horizontal overflow, focus trapped inside dialogs. Usage: node tests/browser/a11y.mjs <appUrl>
import { chromium } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const problems = [];
let screens = 0;

async function audit(p, where) {
  screens++;
  const r = await p.evaluate(() => {
    const out = [];
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden';
    const name = (el) => {
      if (el.getAttribute('aria-label')) return el.getAttribute('aria-label');
      const lb = el.getAttribute('aria-labelledby'); if (lb) return lb.split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
      if (el.id) { const l = document.querySelector(`label[for="${el.id}"]`); if (l) return l.textContent; }
      const wrap = el.closest('label'); if (wrap && wrap !== el && wrap.textContent.trim()) return wrap.textContent;
      if (wrap && wrap.getAttribute('aria-label')) return wrap.getAttribute('aria-label');
      return (el.innerText || el.textContent || '').trim() || el.getAttribute('title') || el.getAttribute('placeholder') || '';
    };
    for (const el of document.querySelectorAll('button, a[href], input:not([type=hidden]), textarea, select, [role=option], [role=row], [role=button]')) {
      if (!visible(el) && !(el.tagName === 'INPUT' && el.type === 'file')) continue;
      if (!name(el).trim()) out.push(`no accessible name: <${el.tagName.toLowerCase()} class="${el.className}">`);
    }
    if (!document.documentElement.lang) out.push('html has no lang');
    const h1 = [...document.querySelectorAll('h1')].filter((x) => !x.closest('[hidden]')); // the chat waits, hidden, behind an info page
    if (h1.length !== 1) out.push(`expected one h1, found ${h1.length}`);
    for (const d of document.querySelectorAll('[role=dialog]')) {
      if (d.getAttribute('aria-modal') !== 'true') out.push('dialog without aria-modal');
      if (!d.getAttribute('aria-label') && !d.getAttribute('aria-labelledby')) out.push('dialog without label');
    }
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id); const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
    if (dup.length) out.push('duplicate ids: ' + [...new Set(dup)].join(','));
    if (document.querySelector('[tabindex]:not([tabindex="0"]):not([tabindex="-1"])')) out.push('positive tabindex');
    for (const img of document.querySelectorAll('img')) if (!img.hasAttribute('alt')) out.push('img without alt');
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`horizontal overflow ${document.documentElement.scrollWidth} > ${innerWidth}`);
    return out;
  });
  for (const x of r) problems.push(`${where}: ${x}`);
}

async function focusStaysIn(p, where, sel) {
  for (let i = 0; i < 25; i++) await p.keyboard.press('Tab');
  const inside = await p.evaluate((s) => !!document.activeElement?.closest(s), sel);
  if (!inside) problems.push(`${where}: focus escaped ${sel}`);
}

// The three sizes run side by side, each in its own browser profile.
await Promise.all(Object.entries({ narrow: { width: 360, height: 640 }, mobile: { width: 390, height: 844 }, desktop: { width: 1280, height: 820 } }).map(async ([size, viewport]) => {
  const ctx = await b.newContext({ viewport, hasTouch: size !== 'desktop', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push(`${size}: pageerror ${e}`));
  await p.goto(url);
  await p.getByText('Skip intro').waitFor();
  await audit(p, `${size} intro`);
  await p.getByText('Skip intro').click();
  await p.getByText('Device key only').waitFor(); // the vault may still be opening
  await audit(p, `${size} setup`);
  await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await audit(p, `${size} chat-empty`);
  await p.locator('.model-btn').click(); await audit(p, `${size} picker`); await p.locator('.hw-btn').first().click(); await p.getByRole('dialog').waitFor(); await audit(p, `${size} picker details`); await focusStaysIn(p, `${size} picker details`, '[role=dialog]'); await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await p.locator('textarea').fill('Show formatting please');
  await p.keyboard.press('Enter');
  try { await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 }); }
  catch (e) { console.log('NO ANSWER at', size, (await p.locator('.msgs').innerText()).slice(-400)); throw e; }
  await audit(p, `${size} chat-answer`);
  await p.getByRole('button', { name: /Show checks/ }).first().click();
  await audit(p, `${size} checks`);
  await p.locator('.badge').click(); await p.getByRole('dialog').waitFor();
  await audit(p, `${size} verify-sheet`); await focusStaysIn(p, `${size} verify-sheet`, '[role=dialog]');
  await p.keyboard.press('Escape');
  await p.getByRole('button', { name: 'Voice input' }).click(); await p.getByText('Voice input on this device').waitFor();
  await audit(p, `${size} voice-consent`); await p.getByRole('button', { name: 'Not now' }).click();
  await p.keyboard.press('Control+Shift+O'); // new chat: the persona picker is on the empty screen
  await p.getByRole('button', { name: 'Manage personas' }).click(); await p.getByRole('dialog').waitFor();
  await audit(p, `${size} personas`); await focusStaysIn(p, `${size} personas`, '[role=dialog]');
  await p.getByRole('button', { name: 'New persona' }).click(); await audit(p, `${size} persona-editor`);
  await p.keyboard.press('Escape');
  await p.getByRole('button', { name: 'Compare', exact: true }).click(); await audit(p, `${size} compare-composer`);
  await p.locator('textarea').fill('Compare these'); await p.keyboard.press('Enter');
  await p.locator('.compare .cmp-col').nth(1).getByRole('button', { name: /Copy answer from/ }).waitFor({ timeout: 30000 });
  await audit(p, `${size} compare-answers`);
  await p.locator('textarea').fill('Leave a guard: a@b.example'); await p.keyboard.press('Enter'); await p.locator('.guard').waitFor();
  await audit(p, `${size} prompt-guard`); await p.locator('textarea').fill('');
  await p.getByRole('button', { name: 'Compare', exact: true }).click();
  if (size !== 'desktop') { await p.getByLabel('Menu', { exact: true }).click(); await audit(p, `${size} drawer`); await focusStaysIn(p, `${size} drawer`, '.drawer'); }
  await p.locator('.acct-row').click(); await p.locator('.acct-menu').waitFor(); await audit(p, `${size} account menu`); await p.keyboard.press('Escape');
  await acctItem(p, /^Credits/); await audit(p, `${size} credits`); await p.keyboard.press('Escape');
  if (size !== 'desktop') await p.getByLabel('Menu', { exact: true }).click();
  await acctItem(p, 'Settings'); await audit(p, `${size} settings`);
  await p.getByRole('button', { name: 'Back up (encrypted file)' }).click(); await p.getByRole('button', { name: 'Generate a passphrase' }).click(); await audit(p, `${size} settings backup`);
  await p.getByRole('button', { name: 'Restore from a backup' }).click(); await audit(p, `${size} settings restore`);
  await p.getByRole('button', { name: 'Import from ChatGPT or Claude' }).click(); await audit(p, `${size} settings import`);
  await p.getByRole('button', { name: 'I have a code from another device' }).click(); await audit(p, `${size} settings sync join`); await p.keyboard.press('Escape');
  // Sheets added after this test was written (2026-12-22): memory, connected assistants, folder instructions, wallet, shortcuts.
  const sheet = async (name, where) => { const d = p.getByRole('dialog', { name }); await d.waitFor(); await audit(p, `${size} ${where}`); await focusStaysIn(p, `${size} ${where}`, '[role=dialog]'); await p.keyboard.press('Escape'); await d.waitFor({ state: 'detached' }); };
  await acctItem(p, 'Settings'); await p.getByRole('button', { name: 'Manage memory' }).click(); await sheet('Memory', 'memory');
  await acctItem(p, 'Settings');
  const conn = p.getByRole('button', { name: 'Manage connected assistants' });
  if (await conn.count()) { await conn.click(); await sheet('Connected assistants', 'connections'); } else await p.keyboard.press('Escape');
  if (size !== 'desktop') await p.getByLabel('Menu', { exact: true }).click();
  await p.locator('.newfolder').click(); await p.getByLabel('New folder name').fill('Work notes'); await p.keyboard.press('Enter');
  await p.getByRole('button', { name: 'Options for folder Work notes' }).click(); await audit(p, `${size} folder menu`);
  await p.getByRole('menuitem', { name: /^Instructions/ }).click(); await sheet('Folder Work notes', 'folder instructions');
  await p.locator('.wallet-toggle').click(); await sheet('Wallet', 'wallet');
  if (size === 'desktop') { await acctItem(p, 'Keyboard shortcuts'); await sheet('Keyboard shortcuts', 'shortcuts'); }
  await p.goto(url + '#/how'); await audit(p, `${size} how`);
  await p.goto(url + '#/verify'); await audit(p, `${size} verify-page`);
  await p.goto(url + '#/integrity'); await p.getByRole('heading', { name: /build manifest|does not match/ }).waitFor({ timeout: 30000 }); await audit(p, `${size} integrity`);
  // the status watcher's first round can take a while right after the stack starts (the page asks again every 15 s)
  await p.goto(url + '#/status'); await p.locator('.scard').first().waitFor({ timeout: 90000 }); await p.getByRole('button', { name: 'Show as table' }).first().click(); await audit(p, `${size} status`);
  await p.goto(url + '#/intro'); await audit(p, `${size} intro-replay`);
  await ctx.close();
}));
await b.close();
console.log(JSON.stringify({ screens, problems }, null, 1));
if (problems.length) process.exit(1);
