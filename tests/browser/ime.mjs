// U-ime: keys that pick or drop a word in a Japanese, Chinese or Korean input method must not act in the app. Before the
// fix, Escape while composing cancelled an edit of the last message (and stopped a streaming answer, closed sheets),
// and Enter while composing in a search field picked the first model or opened the first chat.
// The input method is simulated with key events marked isComposing (and keyCode 229, as Safari sends for the Enter that
// finishes a word). Needs the demo stack with R0_DEMO_MANY=1 (the model list has its search field only when long).
// usage: node tests/browser/ime.mjs <app url> <out dir>   (R0_BROWSER / R0_DEVICE as usual)
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2], out = process.argv[3] ?? '/tmp/r0-ime';
if (!url) { console.error('usage: ime.mjs <app url> <out dir>'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
const phone = process.env.R0_DEVICE === 'iphone', tag = `${browserName}-${phone ? 'phone' : 'desktop'}`;
const b = await chromium.launch();
const ctx = await b.newContext({ ...(phone ? {} : { viewport: { width: 1280, height: 800 } }), extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const results = [];
const ok = (what) => { results.push(what); console.log('ok', what); };

/** One key press as an input method sends it while a word is being written (or, with composing false, Safari's Enter
 *  that finished the word: isComposing false, key code 229). Sent to the focused element, as a real key would be. */
const ime = (key, composing = true) => p.evaluate(([key, composing]) => {
  const e = new KeyboardEvent('keydown', { key, isComposing: composing, bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(e, 'keyCode', { get: () => 229 });
  (document.activeElement ?? document.body).dispatchEvent(e);
}, [key, composing]);

await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
const press = (l) => (phone ? l.tap() : l.click());

// 1. Model list search: Enter, the arrows and Escape while composing leave the list, the search and the model alone.
const modelName = async () => (await p.locator('.model-btn').getAttribute('aria-label')).split(',')[0];
const before = await modelName();
await press(p.locator('.model-btn'));
await p.locator('.picker-list').waitFor();
await p.waitForFunction(() => document.querySelectorAll('.picker-opt').length === 8, null, { timeout: 60000 });
const find = p.getByRole('searchbox', { name: 'Find a model' });
// APP-look: the field sits behind the Search button of the list's header
if (!(await find.count())) await press(p.locator('.picker-head').getByRole('button', { name: 'Search' }));
await find.focus();
await find.fill('beta');
const hiBefore = await p.locator('.picker-list').getAttribute('aria-activedescendant');
await ime('ArrowDown');
assert.equal(await p.locator('.picker-list').getAttribute('aria-activedescendant'), hiBefore, 'ArrowDown while composing moved the highlight');
await ime('Enter');
await ime('Enter', false); // Safari
await p.waitForTimeout(200);
assert.equal(await p.locator('.picker-list').count(), 1, 'Enter while composing closed the model list');
assert.equal(await modelName(), before, 'Enter while composing picked a model');
await ime('Escape');
await p.waitForTimeout(200);
assert.equal(await find.inputValue(), 'beta', 'Escape while composing cleared the search');
assert.equal(await p.locator('.picker-list').count(), 1, 'Escape while composing closed the model list');
ok('model search: Enter, ArrowDown, Escape while composing do nothing');
await p.keyboard.press('Escape'); // clears
assert.equal(await find.inputValue(), '');
await p.keyboard.press('Escape'); // closes
await p.locator('.picker-list').waitFor({ state: 'detached' });
ok('model search: plain Escape still clears, then closes');

// 2. Editing the last message: Escape while composing keeps the edit.
const box = p.locator('textarea');
await box.fill('first question about the moon');
await box.press('Enter');
await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
await box.focus();
await p.keyboard.press('ArrowUp');
await p.getByText('Editing your last message').waitFor();
await p.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
await p.waitForTimeout(100);
await ime('Escape');
await p.waitForTimeout(200);
assert.equal(await p.getByText('Editing your last message').count(), 1, 'Escape while composing cancelled the edit');
assert.equal(await box.inputValue(), 'first question about the moon');
await ime('Enter');
await ime('Enter', false);
await p.waitForTimeout(200);
assert.equal(await p.locator('.msg').count(), 2, 'Enter while composing sent the edit');
await p.screenshot({ path: `${out}/${tag}-editing.png`, caret: 'initial' });
ok('edit: Escape and Enter while composing keep the edit open');
await p.keyboard.press('Escape');
assert.equal(await p.getByText('Editing your last message').count(), 0);
ok('edit: plain Escape still cancels');

// 3. Chat search: Enter while composing does not open the first hit.
await p.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+O' : 'Control+Shift+O');
await p.locator('.bigline .headline') /* APP-look: the empty chat's headline */.waitFor();
const search = p.getByRole('searchbox', { name: 'Search chats on this device' });
if (!(await search.isVisible())) await press(p.getByRole('button', { name: /menu/i }).first());
await search.focus();
await search.fill('moon');
await p.locator('.hist.hit').first().waitFor();
await ime('Enter');
await ime('Enter', false);
await p.waitForTimeout(300);
assert.equal(await p.locator('.bigline .headline') /* APP-look: the empty chat's headline */.count(), 1, 'Enter while composing opened the first search hit');
await ime('Escape');
assert.equal(await search.inputValue(), 'moon', 'Escape while composing cleared the chat search');
ok('chat search: Enter and Escape while composing do nothing');
await search.press('Enter');
await p.locator('.bigline .headline') /* APP-look: the empty chat's headline */.waitFor({ state: 'detached' });
ok('chat search: plain Enter still opens the first hit');

assert.deepEqual(errors, []);
console.log(JSON.stringify({ tag, ok: results.length }));
await b.close();
