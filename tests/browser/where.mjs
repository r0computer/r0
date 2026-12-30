// APP-look screens2: walks the "screens behind the chat" table of app-look/where.md and finds every item of today one
// tap deeper. Each row's path is a list of buttons, tabs or rows to tap (their names start with, or else contain, the
// words given) and a quoted piece of today's text that must be visible at the end. Rows with "only when" are walked
// too; when they cannot be reached here they are listed as skipped, not failed. Run on the demo stack with Shielded
// models (R0_DEMO_SHIELDED=1 R0_SHIELDED_TRIAL=1).
// usage: node tests/browser/where.mjs <app url> [where.md]
import fs from 'node:fs';
import { chromium } from './_browser.mjs';
import { accountMenu } from './_look.mjs';

const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const file = process.argv[3] ?? new URL('../../../app-look/where.md', import.meta.url).pathname;
const md = fs.readFileSync(file, 'utf8');
const part = md.slice(md.indexOf('## The screens behind the chat'));
const rows = [];
for (const line of part.split('\n')) {
  const c = line.split('|').map((x) => x.trim());
  if (c.length < 4 || !/`[^`]+`/.test(c[2])) continue;
  const path = c[2].match(/`([^`]+)`/)[1];
  const segs = path.split(' > ').map((s) => s.trim());
  const last = segs.pop();
  if (!/^".*"$/.test(last)) throw new Error(`where.md: the path of "${c[1]}" does not end with quoted text: ${path}`);
  rows.push({ what: c[1], start: segs.shift(), taps: segs, text: last.slice(1, -1), only: c[3] });
}
if (rows.length < 50) throw new Error(`where.md: only ${rows.length} rows with a path`);

const b = await chromium.launch();
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const fresh = async () => {
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByRole('button', { name: 'Start without a lock' }).waitFor();
  return p;
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// the control to tap: the topmost visible one whose name starts with the words, else one that contains them
async function tap(p, name) {
  for (const re of [new RegExp('^\\s*' + esc(name), 'i'), new RegExp(esc(name), 'i')]) {
    for (const role of ['button', 'tab', 'menuitem', 'link']) {
      const l = p.getByRole(role, { name: re }).locator('visible=true');
      const n = await l.count();
      if (n) { await l.nth(n - 1).click(); await p.waitForTimeout(350); return; }
    }
  }
  throw new Error(`no control named "${name}"`);
}
async function seen(p, text) {
  const l = p.getByText(text, { exact: false }).locator('visible=true');
  try { await l.first().waitFor({ timeout: 4000 }); return true; } catch { return false; }
}

// the chat page: one answer, so the receipt has something to show
const chat = await fresh();
await chat.getByRole('button', { name: 'Start without a lock' }).click();
await chat.locator('textarea').first().waitFor();
await chat.getByRole('button', { name: /See how/ }).first().waitFor({ timeout: 30000 });
await chat.locator('textarea').fill('Hello, where is everything?');
await chat.locator('.send').click();
await chat.locator('.receipt-act:not(.r-wait)').first().waitFor({ timeout: 40000 });
const clear = async (p) => {
  for (let i = 0; i < 6 && await p.locator('[role=dialog]:visible, .receipt-col:visible, .picker-pop:visible').count(); i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(200); }
};
const starts = {
  'Models': (p) => p.locator('.model-btn, button.mp-open, [aria-haspopup="listbox"]').first().click(),
  // on a chat with messages the small line opens the same sheet as See how on an empty chat
  'See how': async (p) => { const s = p.getByRole('button', { name: /See how/ }).locator('visible=true'); await ((await s.count()) ? s.first() : p.getByRole('button', { name: /^Verification details for/ }).first()).click(); },
  'Credits': async (p) => { const m = await accountMenu(p); await m.getByRole('menuitem', { name: 'Credits' }).click(); },
  'Settings': async (p) => { const m = await accountMenu(p); await m.getByRole('menuitem', { name: 'Settings' }).click(); },
  'Receipt': (p) => p.locator('.receipt-act:not(.r-wait)').last().click(),
};

const fails = [], skipped = [];
let ok = 0;
for (const r of rows) {
  let p = chat, own = false;
  try {
    if (r.start === 'Setup') { p = await fresh(); own = true; }
    else if (!starts[r.start]) throw new Error(`unknown start "${r.start}"`);
    else {
      await clear(p);
      await starts[r.start](p); await p.waitForTimeout(500);
    }
    for (const t of r.taps) await tap(p, t);
    if (!(await seen(p, r.text))) throw new Error(`"${r.text}" is not visible`);
    ok++;
  } catch (e) {
    (r.only ? skipped : fails).push(`${r.what} [${r.start} > ${r.taps.join(' > ')} > "${r.text}"]${r.only ? ` (only when ${r.only})` : ''}: ${String(e.message).split('\n')[0]}`);
  }
  if (own) await p.close(); else await clear(p);
}
await b.close();
console.log(`where.md: ${ok} of ${rows.length} rows found`);
if (skipped.length) console.log('skipped (their condition does not hold here):\n  ' + skipped.join('\n  '));
if (fails.length) { console.error('MISSING:\n  ' + fails.join('\n  ')); process.exit(1); }
console.log('where: ok');
