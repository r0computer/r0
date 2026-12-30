// Headless browser smoke test against a running app (default http://127.0.0.1:14173).
// R0_SMOKE_DESKTOP=1 runs it at 1440 x 900 instead of the 390 px phone.
import { chromium } from './_browser.mjs';
import { everyCheck } from './_acct.mjs';
import { receiptDetails } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const p = await b.newPage({ viewport: process.env.R0_SMOKE_DESKTOP ? { width: 1440, height: 900 } : { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const badge = await p.locator('.badge').innerText();
await p.locator('textarea').fill('Hello from the smoke test, keep this secret');
await p.locator('.send').click();
try { await p.locator('.msg.assistant').filter({ hasText: /This is|answer|\w{3,}/ }).first().waitFor({ timeout: 30000 }); await p.locator('.meta').first().waitFor({ timeout: 30000 }); }
catch (e) { await p.screenshot({ path: '/tmp/r0t/fail.png' }); console.log('ERRORS', errors, await p.locator('body').innerText()); throw e; }
try { await p.locator('.receipt-act:not(.r-wait)').first().waitFor({ timeout: 20000 }); } catch (e) { console.log('ERRORS', errors, (await p.locator('.msgs').innerText()).slice(-800)); throw e; }
const answer = await p.locator('.msg.assistant').last().innerText();
await p.screenshot({ path: process.argv[3] ?? '/tmp/r0-chat.png' });
await p.locator('.badge').click();
await everyCheck(p); await p.getByText('Re-verify now').waitFor();
await p.screenshot({ path: (process.argv[3] ?? '/tmp/r0-chat.png').replace('.png', '-verify.png') });
await p.keyboard.press('Escape');
await p.locator('.receipt-act:not(.r-wait)').first().click();
await receiptDetails(p); // APP-look: the downloads stand behind Details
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
await p.locator('.page-rows').getByRole('button', { name: 'Paste it instead' }).click(); // APP-rest: the paste box is behind a row
await p.locator('textarea.paste').fill(receipt);
await p.locator('textarea.paste').dispatchEvent('change');
await p.getByText(/Receipt is valid|Receipt failed/).waitFor({ timeout: 30000 });
const verdict = await p.locator('.page').innerText();
await p.screenshot({ path: (process.argv[3] ?? '/tmp/r0-chat.png').replace('.png', '-receipt.png'), fullPage: true });
console.log(JSON.stringify({ badge, answer: answer.slice(0, 160), verdict: verdict.slice(0, 900), errors }, null, 1));
await b.close();
