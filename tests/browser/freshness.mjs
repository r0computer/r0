// Item 58: the verification sheet says when this device checked the enclave and until when messages use it.
// usage: node tests/browser/freshness.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { everyCheck } from './_acct.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 90000 });
await p.locator('.badge').click();
await everyCheck(p); // APP-look: the verification sheet is the check sheet's "Every check, one by one" page
const f = p.locator('.sheet .freshness, aside.receipt-col .freshness'); // APP-look: on the desktop the check sheet is the right column
await f.waitFor({ timeout: 10000 });
const t = await f.innerText();
if (!/^This device checked the enclave (just now|\d+ minutes? ago)\. Messages sent until .+ use this check; after that the next message checks again first\.$/.test(t)) fail('text: ' + t);
await f.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/freshness-sheet.png` });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, text: t }));
await b.close();
