// Item 79: Settings shows how much data privacy padding used on this device (counted locally).
// usage: node tests/browser/padused.mjs <app url> <out dir>   (local demo stack; sends one message)
import { showChecks } from './_look.mjs';
import { chromium } from './_browser.mjs';
import { settingsPage } from './_acct.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await settingsPage(p, 'Hide their timing'); // APP-look: Settings > Hide their timing
const line = p.locator('.pad-used');
await line.waitFor({ timeout: 10000 });
const before = await line.innerText();
if (!/^Padding used 0 bytes of data on this device in the last 30 days \(counted here, never sent\)\.$/.test(before)) fail('before: ' + before);
await p.keyboard.press('Escape');
await p.locator('textarea').fill('hello there');
await p.locator('.send').click();
await p.locator('.msg.assistant .answer-row').last().waitFor({ timeout: 60000 });
await p.locator('.send:not(.stop)').waitFor({ timeout: 90000 });
await p.waitForTimeout(500);
await settingsPage(p, 'Hide their timing'); // APP-look: Settings > Hide their timing
await line.waitFor({ timeout: 10000 });
const after = await line.innerText();
const m = /^Padding used (\d+(?:\.\d)?) (bytes|KB|MB) of data/.exec(after);
if (!m || (m[2] === 'bytes' && Number(m[1]) === 0)) fail('after: ' + after);
await line.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/pad-used.png` });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, after }));
await b.close();
