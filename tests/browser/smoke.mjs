// Headless browser smoke test against a running app (default http://127.0.0.1:14173).
import { chromium } from './_browser.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const badge = await p.locator('.badge').innerText();
await p.locator('textarea').fill('Hello from the smoke test, keep this secret');
await p.locator('.send').click();
try { await p.locator('.msg.assistant').filter({ hasText: /This is|answer|\w{3,}/ }).first().waitFor({ timeout: 30000 }); await p.locator('.meta').first().waitFor({ timeout: 30000 }); }
catch (e) { await p.screenshot({ path: '/tmp/r0t/fail.png' }); console.log('ERRORS', errors, await p.locator('body').innerText()); throw e; }
try { await p.locator('.meta button.link').first().waitFor({ timeout: 20000 }); } catch (e) { console.log('ERRORS', errors, (await p.locator('.msgs').innerText()).slice(-800)); throw e; }
const answer = await p.locator('.msg.assistant').last().innerText();
await p.screenshot({ path: process.argv[3] ?? '/tmp/r0-chat.png' });
await p.locator('.badge').click();
await p.getByText('Re-verify now').waitFor();
await p.screenshot({ path: (process.argv[3] ?? '/tmp/r0-chat.png').replace('.png', '-verify.png') });
await p.keyboard.press('Escape');
await p.locator('.meta button.link').first().click();
const dl = p.waitForEvent('download');
await p.getByText('Download receipt with conversation').click();
const f = await (await dl).path();
const fs = await import('node:fs');
const receipt = fs.readFileSync(f, 'utf8');
await p.getByText('r0 command line').waitFor();
await p.screenshot({ path: (process.argv[3] ?? '/tmp/r0-chat.png').replace('.png', '-receipt-dialog.png') });
fs.writeFileSync((process.argv[3] ?? '/tmp/r0-chat.png').replace('.png', '-receipt.json'), receipt); // for: node dist/cli/r0.mjs verify <file>
await p.keyboard.press('Escape');
// verify page
await p.goto(url + '#/verify');
await p.locator('textarea.paste').evaluate((el, v) => { el.closest('details').open = true; }, receipt);
await p.locator('textarea.paste').fill(receipt);
await p.locator('textarea.paste').dispatchEvent('change');
await p.getByText(/Receipt is valid|Receipt failed/).waitFor({ timeout: 30000 });
const verdict = await p.locator('.page').innerText();
await p.screenshot({ path: (process.argv[3] ?? '/tmp/r0-chat.png').replace('.png', '-receipt.png'), fullPage: true });
console.log(JSON.stringify({ badge, answer: answer.slice(0, 160), verdict: verdict.slice(0, 900), errors }, null, 1));
await b.close();
