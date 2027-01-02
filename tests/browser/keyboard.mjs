// SA-keyboard (demo stack started with R0_DEMO_MANY=1): the whole first visit with the keyboard only, no mouse or tap.
// Intro, setup, first message, model picker, the verification sheet and the receipt. Each screen change must leave
// focus somewhere useful (never on <body>), each sheet must take focus and give it back on Escape, and the picker's
// highlighted row must stay inside the visible part of the list on a short window.
// usage: node tests/browser/keyboard.mjs <app url>   (R0_BROWSER as usual)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 520 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const focus = () => p.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? 'body' : `${e.tagName.toLowerCase()}.${e.className}|${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 60)}`; });
const tabTo = async (re, back = false) => {
  for (let i = 0; i < 40; i++) { await p.keyboard.press(back ? 'Shift+Tab' : 'Tab'); const f = await focus(); if (re.test(f)) return f; }
  throw new Error(`Tab never reached ${re}; at ${await focus()}`);
};
const settle = () => p.waitForTimeout(350);

await p.goto(url);
await p.locator('.intro-h').waitFor();
// Intro: each step starts at its heading.
for (let i = 0; i < 2; i++) { assert.match(await focus(), /^h1\.intro-h/); await tabTo(/^button\.btn\|Next/); await p.keyboard.press('Enter'); await settle(); }
assert.match(await focus(), /^h1\.intro-h/);
await tabTo(/\|Start$/); await p.keyboard.press('Enter'); await settle();
// Setup: was <body> before SA-keyboard.
assert.match(await focus(), /^h1/, 'setup screen: focus should start at its heading');
await tabTo(/Start without a lock/); await p.keyboard.press('Enter');
await p.locator('textarea').waitFor();
await p.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA', null, { timeout: 5000 }).catch(() => {});
assert.match(await focus(), /^textarea/, 'chat: focus should start in the message box');

await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
await p.keyboard.type('hello from the keyboard'); await p.keyboard.press('Enter');
await p.locator('.msg.user', { hasText: 'hello from the keyboard' }).waitFor({ timeout: 10000 });
await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });

// Model picker: highlight stays visible on a short window, Enter picks, focus returns to the button.
const before = await p.locator('.model-btn').getAttribute('aria-label');
await tabTo(/^button\.model-btn/, true); await p.keyboard.press('Enter');
await p.locator('.picker-list').waitFor();
const rows = await p.locator('.picker-opt').count();
assert.ok(rows >= 8, `expected the long list (R0_DEMO_MANY=1), got ${rows} rows`);
const visible = () => p.evaluate(() => {
  const l = document.querySelector('.picker-list'), id = l?.getAttribute('aria-activedescendant'), r = id && document.getElementById(id);
  if (!l || !r) return { id, ok: false };
  const a = l.getBoundingClientRect(), c = r.getBoundingClientRect();
  return { id, ok: c.top >= a.top - 1 && c.bottom <= a.bottom + 1, overflow: l.scrollHeight > l.clientHeight };
});
const v0 = await visible(); assert.ok(v0.overflow, 'the list should scroll at this window height; test needs a shorter window');
await p.keyboard.press('End'); await settle();
let v = await visible(); assert.equal(v.id, `mp-${rows - 1}`, 'End goes to the last row'); assert.ok(v.ok, 'End: last row not visible');
await p.keyboard.press('Home'); await settle();
v = await visible(); assert.equal(v.id, 'mp-0'); assert.ok(v.ok, 'Home: first row not visible');
for (let i = 1; i < rows; i++) { await p.keyboard.press('ArrowDown'); v = await visible(); assert.ok(v.ok, `ArrowDown to row ${i}: highlight not visible`); }
await p.keyboard.press('PageUp'); await settle(); v = await visible(); assert.ok(v.ok, 'PageUp: highlight not visible');
await p.keyboard.press('Home'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await settle();
assert.equal(await p.locator('.picker-list').count(), 0, 'Enter should close the picker');
assert.match(await focus(), /^button\.model-btn/, 'focus should return to the model button');
const after = await p.locator('.model-btn').getAttribute('aria-label');
assert.notEqual(after, before, 'Enter on another row should change the model');

// Sheets: focus moves in, Escape closes and gives focus back to the opener. APP-look: an answer's Receipt button opens the
// receipt, a column beside the chat on a wide screen (aside.receipt-col, same name), a sheet otherwise.
for (const [opener, name] of [[/^button\.badge/, 'Verification'], [/^button\.act receipt-act[^|]*\|Receipt/, 'Answer receipt']]) {
  await p.locator('textarea').focus();
  const at = await tabTo(opener, true); await p.keyboard.press('Enter'); await settle();
  // APP-look: on a wide screen the check opens as the column beside the chat, named by its own title (the check result)
  const inside = await p.evaluate((n) => { const s = [...document.querySelectorAll('[role=dialog], aside.receipt-col')].find((d) => d.getAttribute('aria-label') === n || (n === 'Verification' && d.matches('aside.receipt-col'))); return !!s && s.contains(document.activeElement); }, name);
  assert.ok(inside, `${name}: focus should move into the sheet`);
  await p.keyboard.press('Escape'); await settle();
  assert.equal(await focus(), at, `${name}: Escape should return focus to its opener`);
}
assert.equal(await p.locator('.page-watch').count(), 0, 'no page watch warning (focus code must not set attributes by hand)');
console.log(JSON.stringify({ rows, picked: after, errors }));
await b.close();
if (errors.length) process.exit(1);
