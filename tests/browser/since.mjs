// Item 43: "Since your last chat with this model" in the verification sheet. Before any message nothing is shown;
// after a message the sheet says the measured software is the same as at that chat. Incognito chats record nothing
// (checked in the unit tests). Demo mode only locally, so the "changed" view is covered by unit tests.
// usage: node tests/browser/since.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { everyCheck } from './_acct.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('.badge').click();
await everyCheck(p); await p.getByText('Re-verify now').waitFor();
await new Promise((r) => setTimeout(r, 1500));
if (await p.getByText('Since your last chat with this model').count()) fail('shown before any message');
await p.keyboard.press('Escape');
await p.locator('textarea').fill('First message for the since-last test');
await p.locator('.send').click();
await p.locator('.receipt-act:not(.r-wait)').first().waitFor({ timeout: 40000 });
await p.locator('.badge').click();
await everyCheck(p); // APP-look: the verification sheet stands behind "Every check, one by one"
const sec = p.locator('.since-last');
await sec.waitFor({ timeout: 10000 });
const t = await sec.innerText();
if (!/Same measured software as your last chat with this model/.test(t)) fail('text: ' + t);
await sec.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/since-same.png` });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, text: t.replace(/\s+/g, ' ').slice(0, 160) }));
await b.close();
