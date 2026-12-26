// Accessibility + layout audit (demo stack) on every screen at 360px, 390px and desktop width.
// Checks: accessible names, html lang, one h1, labelled modal dialogs, unique ids, no positive tabindex,
// no horizontal overflow, focus trapped inside dialogs. Usage: node tests/browser/a11y.mjs <appUrl>
import { chromium } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
import { audit as sharedAudit, focusStaysIn as sharedFocus } from './_audit.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const problems = [];
let screens = 0;

async function audit(p, where) { screens++; await sharedAudit(p, where, problems); }
const focusStaysIn = (p, where, sel) => sharedFocus(p, where, sel, problems);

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
  await p.keyboard.press('Control+Enter');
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
  await p.locator('textarea').fill('Compare these'); await p.keyboard.press('Control+Enter');
  await p.locator('.compare .cmp-col').nth(1).getByRole('button', { name: /Copy answer from/ }).waitFor({ timeout: 30000 });
  await audit(p, `${size} compare-answers`);
  await p.locator('textarea').fill('Leave a guard: a@b.example'); await p.keyboard.press('Control+Enter'); await p.locator('.guard').waitFor();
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
  await p.locator('.newfolder').click(); await p.getByLabel('New folder name').fill('Work notes'); await p.keyboard.press('Control+Enter');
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
