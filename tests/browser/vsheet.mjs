// U-panel: the verification sheet leads with one plain sentence; each check is a short title with a status word, and
// the technical text is folded under "Details" (and the identity block under "Technical details") but still there.
// APP-look: Every check, one by one is a page (.ck-every), not a sheet.
// usage: node tests/browser/vsheet.mjs <app url> <out dir> [--no-send]   (works on production: it sends nothing)
import { chromium } from './_browser.mjs';
import { everyCheck } from './_acct.mjs';
const [url, out] = process.argv.slice(2);
const phone = process.env.R0_DEVICE === 'iphone';
const b = await chromium.launch();
const p = await b.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
await p.locator('.badge').click();
await everyCheck(p); await p.getByText('Re-verify now').waitFor();
const summary = (await p.locator('.ck-every .plain-summary').textContent())?.trim() ?? '';
if (!/^(Hardware verified|Not verified|Demo mode|Not checked yet)/.test(summary)) await fail('no plain summary: ' + summary);
const rows = p.locator('.ck-every ul.checks.plain > li');
const n = await rows.count();
if (!n) await fail('no check rows');
for (let i = 0; i < n; i++) {
  const r = rows.nth(i);
  if (!(await r.locator('.pill').count())) await fail(`row ${i} has no status word`);
  if (await r.locator('.pc-more').getAttribute('open') !== null) await fail(`row ${i}: details open by default`);
  if (!(await r.locator('.pc-more .doclink').count())) await fail(`row ${i}: technical details missing`);
}
// failed rows show their reason without opening anything
const failed = p.locator('.ck-every ul.checks.plain > li.fail');
for (let i = 0; i < await failed.count(); i++) if (!(await failed.nth(i).locator('.fail-why').isVisible())) await fail('failed row hides its reason');
await p.screenshot({ path: `${out}/vsheet${phone ? '-phone' : ''}.png`, fullPage: false });
await p.locator('.ck-every .pc-more > summary').first().click();
if (!(await p.locator('.ck-every .pc-more').first().locator('.doclink').isVisible())) await fail('details do not open');
if (await p.locator('.ck-every details.tech').count()) {
  await p.locator('.ck-every details.tech > summary').click();
  await p.locator('.ck-every details.tech dl.kv').waitFor();
}
await p.screenshot({ path: `${out}/vsheet-open${phone ? '-phone' : ''}.png`, fullPage: false });
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, summary, rows: n }));
await b.close();
