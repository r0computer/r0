// Item 78: a message that is not sent says why and links to the docs section that explains it.
// usage: node tests/browser/errorlinks.mjs <app url> <out dir>   (local demo stack; strict mode refuses demo enclaves)
import { chromium } from './_browser.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.addInitScript(() => localStorage.setItem('r0-strict', '1'));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('textarea').fill('hello');
await p.locator('.send').click();
const err = p.locator('.error[role=alert]').last();
await err.waitFor({ timeout: 60000 });
const text = await err.innerText();
if (!/^Strict mode: not every check passed/.test(text)) fail('error text: ' + text);
const link = err.locator('a.doclink');
if ((await link.count()) !== 1) fail('no docs link under the error');
const href = await link.getAttribute('href');
if (href !== 'https://docs.r0.computer/verify.html#the-badge') fail('href ' + href);
if ((await link.getAttribute('rel')) !== 'noopener noreferrer') fail('rel');
await err.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/error-doclink.png` });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, href }));
await b.close();
