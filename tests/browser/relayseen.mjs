// Item 60: each answer's checks panel says what the relay saw (request size class, answer pieces, duration).
// usage: node tests/browser/relayseen.mjs <app url> <out dir>   (local demo stack: sends a message)
import { showChecks } from './_look.mjs';
import { chromium } from './_browser.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('textarea').fill('What does the relay see?');
await p.locator('.send').click();
await p.locator('.msg.assistant .answer-row').first().waitFor({ timeout: 40000 });
await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
await showChecks(p, p.locator('.msg.assistant').first()); // APP-look: More > Show checks
const r = p.locator('.vpanel .relay-seen');
await r.waitFor({ timeout: 10000 });
const t = await r.innerText();
if (!/^What the relay saw \(it also sees your IP address; r0 runs this relay and also the gateway, so keeping your IP address apart from your messages relies on r0\. An independent relay: soon\): your request as [\d,]+ bytes, padded to a size class, and the answer as encrypted pieces \(([\d,]+) of 532 bytes[^)]*\) (over [\d.]+ seconds|in under a second)\. It could read neither\.( The answer's total size was rounded up to a size class \(at most 1\.5 times its length\)\.)?( The answer came (at a steady pace|with padding while the model was quiet)[^]*?)? The answer was encrypted to a key made on this device for this message and erased once the answer was open, so a later theft of r0's relay key cannot open a recording of it\.$/.test(t)) fail('text: ' + t);
await p.reload();
await p.locator('.history .hist').first().click();
await p.locator('.msg.assistant .answer-row').first().waitFor({ timeout: 30000 });
await showChecks(p, p.locator('.msg.assistant').first()); // APP-look: More > Show checks
if ((await p.locator('.vpanel .relay-seen').innerText()) !== t) fail('not kept after reload');
await p.locator('.vpanel .relay-seen').scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/relay-seen.png` });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, text: t }));
await b.close();
