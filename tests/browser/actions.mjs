// E2E (demo stack): copy, regenerate, edit last message, stop, keyboard shortcuts. Asserts, and screenshots the new states.
// Usage: node tests/browser/actions.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import { ownActions } from './_look.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-actions';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
if (browserName === 'chromium') await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
const p = await ctx.newPage();
const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
const results = {};
const msgs = () => p.locator('.msg').count();
const waitIdle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });

await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });

// send
await p.locator('textarea').fill('first question');
await p.keyboard.press('Enter');
await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
await waitIdle();
assert.equal(await msgs(), 2);

// copy answer
await p.getByRole('button', { name: 'Copy answer' }).last().click();
// WebKit has no clipboard permission to grant, so there only the button is exercised
const clip = browserName === 'chromium' ? await p.evaluate(() => navigator.clipboard.readText()) : 'demo mode (not read back)';
assert.match(clip, /demo mode/i);
results.copy = clip.slice(0, 40);

// regenerate: still 2 messages, new answer
await p.getByRole('button', { name: 'Regenerate answer' }).click();
await waitIdle();
await p.getByRole('button', { name: 'Copy answer' }).waitFor();
assert.equal(await msgs(), 2);
results.regenerate = 'ok';

// edit last via ArrowUp in the empty box
await p.locator('textarea').focus();
await p.keyboard.press('ArrowUp');
await p.getByText('Editing your last message').waitFor();
assert.equal(await p.locator('textarea').inputValue(), 'first question');
await p.screenshot({ path: `${out}/11-editing-desktop.png` });
// Esc cancels editing
await p.keyboard.press('Escape');
assert.equal(await p.getByText('Editing your last message').count(), 0);
// edit and send
await ownActions(p); // APP-look: the own message's buttons show on hover
await p.getByRole('button', { name: 'Edit your last message' }).click();
await p.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA'); // the app puts the cursor at the end one frame later
await p.locator('textarea').fill('first question, edited with four more words');
await p.keyboard.press('Enter');
await waitIdle();
await p.getByRole('button', { name: 'Copy answer' }).waitFor();
assert.equal(await msgs(), 2);
assert.equal(await p.locator('.user-text').last().innerText(), 'first question, edited with four more words');
assert.match(await p.locator('.msg.assistant').last().innerText(), /had 7 words/);
results.edit = 'ok';

// stop with Esc while streaming
await p.locator('textarea').fill('Show formatting please');
await p.keyboard.press('Enter');
await p.locator('.send.stop').waitFor({ timeout: 10000 });
await p.keyboard.press('Escape');
await waitIdle();
await p.getByText(/^Stopped/).waitFor({ timeout: 5000 });
results.stop = 'ok';

// shortcuts: '/' focuses, '?' opens help, Mod+Shift+O new chat
await p.locator('body').click({ position: { x: 900, y: 300 } });
await p.keyboard.press('/');
assert.equal(await p.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
await p.locator('.msgs').click({ position: { x: 5, y: 5 } });
await p.keyboard.press('Shift+?');
await p.getByRole('dialog', { name: 'Keyboard shortcuts' }).waitFor();
await p.screenshot({ path: `${out}/12-shortcuts-desktop.png` });
await p.keyboard.press('Escape');
await p.keyboard.press('Control+Shift+O');
await p.locator('.bigline .headline').filter({ hasText: 'Ask anything.' }).waitFor(); // APP-look: the empty chat's headline
// a Russian layout: Ctrl+K gives key 'л' on the physical K key; search must still open (Ctrl and Cmd both set, so the
// test holds on either platform)
await p.locator('.msgs').click({ position: { x: 5, y: 5 } });
await p.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'л', code: 'KeyK', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true })));
await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search chats on this device', null, { timeout: 5000 });
results.shortcuts = 'ok';

console.log(JSON.stringify({ results, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
