// NIGHT-1ac (demo stack, phone size): when an answer ends, the polite status region says so (model, length), never the
// answer's text. Usage: node tests/browser/answerannounce.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click(); await p.getByText('Device key only').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
await p.locator('.composer textarea').fill('hello there');
await p.locator('.composer textarea').press('Control+Enter');
await p.locator('.msg.assistant .mverify').first().waitFor({ timeout: 60000 });
const live = p.locator('.sr-only[role="status"][aria-live="polite"]');
await p.waitForFunction(() => /^Answer ready/.test(document.querySelector('.sr-only[role="status"][aria-live="polite"]')?.textContent ?? ''), null, { timeout: 15000 });
const said = await live.innerText(), answer = (await p.locator('.msg.assistant').last().innerText()).trim();
assert.match(said, /^Answer ready from .+, [\d,]+ words?\.$/);
assert.ok(!said.includes(answer.split(/\s+/).slice(0, 4).join(' ')), 'answer text announced');
assert.deepEqual(errors, []);
await b.close();
console.log(`answerannounce: all passed (${browserName}): "${said}"`);
