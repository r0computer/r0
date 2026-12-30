// LIVE smoke test (3 real inference requests, smallest model first, short prompts). Log every run in PROGRESS.md.
// 1 request: markdown rendering + the receipt (saved for `r0 verify`, which checks the ML-DSA signature).
// 2 requests: compare mode, the smallest model and one other, each with a receipt.
// usage: node tests/browser/live-smoke.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true })).newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const r = {};
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.model-btn').click();
const opt = p.locator('.picker-opt').filter({ has: p.locator('.opt-tags .tag', { hasText: /^1 credit \/ message/ }) }).filter({ has: p.locator('.hw.ok') }).first();
await opt.waitFor({ timeout: 120000 });
r.model = await opt.locator('.mono').innerText();
await opt.click();
await p.locator('.badge').filter({ hasText: /Verified|Partly|Not verified:/ }).waitFor({ timeout: 90000 });
r.badge = await p.locator('.badge').innerText();
const idle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 120000 });

// 1. markdown + receipt
await p.locator('textarea').fill('Reply only with a markdown bullet list of two colors.');
await p.locator('.send').click();
await p.locator('.meta button.link', { hasText: 'Receipt' }).first().waitFor({ timeout: 120000 });
await idle();
const md = p.locator('.msg.assistant .md').last();
r.markdownItems = await md.locator('ul > li, ol > li').count();
r.answer1 = (await md.innerText()).slice(0, 80);
await p.screenshot({ path: `${out}/live-markdown.png` });
await p.locator('.meta button.link', { hasText: 'Receipt' }).first().click();
const dl = p.waitForEvent('download');
await p.getByText('Download receipt with conversation').click();
fs.writeFileSync(`${out}/live-receipt.json`, fs.readFileSync(await (await dl).path()));
await p.keyboard.press('Escape');

// 2. compare mode (new chat)
await p.getByRole('button', { name: /New chat/ }).first().click();
await p.getByRole('button', { name: 'Compare', exact: true }).waitFor({ timeout: 60000 });
await p.getByRole('button', { name: 'Compare', exact: true }).click();
r.compareWith = await p.locator('.sel-btn.cmp-select').getAttribute('data-value');
await p.locator('textarea').fill('Reply with one word: ok');
await p.keyboard.press('Enter');
const cols = p.locator('.compare .cmp-col');
await cols.nth(1).waitFor({ timeout: 60000 });
for (let k = 0; k < 2; k++) await cols.nth(k).getByRole('button', { name: 'Receipt' }).waitFor({ timeout: 120000 });
r.compare = [];
for (let k = 0; k < 2; k++) r.compare.push({ head: (await cols.nth(k).locator('.cmp-head').innerText()).replace(/\s+/g, ' ').slice(0, 80), answer: (await cols.nth(k).locator('.md').innerText()).slice(0, 40) });
await p.screenshot({ path: `${out}/live-compare.png` });
r.errors = errors;
console.log(JSON.stringify(r, null, 1));
await b.close();
