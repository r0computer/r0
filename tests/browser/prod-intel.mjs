// Items 53-54 on production: the verification sheet's Intel check names the TCB evaluation; advisory links (if any)
// point at Intel; the status page shows Intel's verdict once r0's watch has a round with it. Sends no message.
// usage: node tests/browser/prod-intel.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 1000 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.getByText(/Verified: hardware enclave|Verified: sealed enclave|Partly verified|Not verified/).first().waitFor({ timeout: 90000 });
await p.locator('.badge').click();
const li = p.locator('.sheet ul.checks > li').filter({ hasText: 'Hardware quote is signed by Intel' }).first();
await li.waitFor({ timeout: 30000 });
const text = await li.innerText();
if (!/Intel TCB evaluation \d+;/.test(text)) fail('no evaluation: ' + text);
const links = await li.locator('a:not(.doclink)').evaluateAll((as) => as.map((a) => a.href));
for (const h of links) if (!/^https:\/\/www\.intel\.com\/content\/www\/us\/en\/security-center\/advisory\/intel-sa-\d{5}\.html$/.test(h)) fail('bad link ' + h);
await li.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/intel-verdict-sheet.png` });
await p.keyboard.press('Escape');
await p.goto(url + '#/status');
await p.locator('.scard').first().waitFor({ timeout: 30000 });
const lines = await p.locator('.intel-line').allInnerTexts();
if (lines.length) { await p.locator('.intel-line').first().scrollIntoViewIfNeeded(); await p.screenshot({ path: `${out}/intel-verdict-status.png` }); }
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, intel: text.replace(/\s+/g, ' ').slice(0, 220), advisoryLinks: links.length, statusLines: lines.slice(0, 3) }));
await b.close();
