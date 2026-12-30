// Production check (item 112): loading app.r0.computer and finishing setup raises no page-watch warning (r0's own
// production page, CSP and lazy chunks are not mistaken for a change). No model request is sent.
// usage: node tests/browser/prod-pagewatch.mjs [url]
import { chromium } from './_browser.mjs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 820 } });
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('textarea').waitFor({ timeout: 30000 });
await p.locator('.badge').filter({ hasText: /Verified|Partly|Demo/ }).waitFor({ timeout: 60000 }).catch(() => {});
for (const h of ['#/how', '#/verify', '#/status']) { await p.evaluate((x) => { location.hash = x; }, h); await p.waitForTimeout(2000); }
await p.evaluate(() => { location.hash = ''; });
await p.locator('textarea').waitFor({ timeout: 10000 });
await p.waitForTimeout(1000);
const n = await p.locator('.page-watch').count();
console.log(n ? 'FAIL: ' + (await p.locator('.page-watch').innerText()) : 'ok: no page-watch warning in production');
await b.close();
process.exit(n ? 1 : 0);
