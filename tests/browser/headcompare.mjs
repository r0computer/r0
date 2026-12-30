// Item 44: compare key log heads. The Verify this app page shows this device's head code; pasting it back says
// "Same log", pasting something else says it is not a valid head.
// usage: node tests/browser/headcompare.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url.replace(/\/$/, '') + '/#/integrity/compare'); // APP-rest: Compare with someone else is a row; this address opens it
const codeEl = p.locator('.head-code');
await codeEl.waitFor({ timeout: 60000 });
const code = (await codeEl.innerText()).trim();
if (!/^r0head1:\d+:[0-9a-f]{64}:/.test(code)) fail('code: ' + code);
const box = p.getByLabel('Their head code');
await box.fill('hello');
await p.getByRole('button', { name: 'Compare', exact: true }).click();
await p.locator('.compare-result').filter({ hasText: 'Not a valid head.' }).waitFor({ timeout: 20000 });
await box.fill(code);
await p.getByRole('button', { name: 'Compare', exact: true }).click();
const res = p.locator('.compare-result').filter({ hasText: 'Same log.' });
await res.waitFor({ timeout: 30000 });
await p.locator('.head-compare').scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/headcompare-same.png` });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, code: code.slice(0, 40), result: (await res.innerText()).slice(0, 100) }));
await b.close();
