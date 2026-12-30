// Item 57: the relay sees only size classes. Two chats, one with a 2-character message and one with a
// 300-character message, produce chat requests of the same size at the relay.
// usage: node tests/browser/padding.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
const [url] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
let sizes = [];
p.on('request', (r) => { if (r.url().endsWith('/api/relay') && r.method() === 'POST') sizes.push(r.postDataBuffer()?.length ?? -1); });
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const send = async (text, n) => {
  sizes = [];
  await p.locator('textarea').fill(text);
  await p.locator('.send').click();
  await p.waitForFunction((k) => document.querySelectorAll('.receipt-act:not(.r-wait)').length >= k /* APP-look: the answer's Receipt */, n, { timeout: 40000 });
  await new Promise((r) => setTimeout(r, 1500));
  return Math.max(...sizes);
};
const short = await send('hi', 1);
await p.getByRole('button', { name: /New chat/ }).first().click();
const long = await send('x'.repeat(300) + ' end of a long message', 1);
if (!(short > 1024)) fail('no relay chat request seen: ' + short);
if (short !== long) fail(`sizes differ: ${short} vs ${long}`);
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, short, long }));
await b.close();
