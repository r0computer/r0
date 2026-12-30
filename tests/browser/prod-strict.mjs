// Production check for item 37: the strict mode setting is offered and toggles (no message is sent).
// usage: node tests/browser/prod-strict.mjs <app url>
import { chromium } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge').waitFor({ timeout: 60000 });
const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click();
await acctItem(p, 'Settings');
const box = p.getByLabel(/Check the enclave again before every message/);
await box.waitFor({ timeout: 10000 });
const was = await box.isChecked();
await box.check();
const on = await p.evaluate(() => localStorage.getItem('r0-strict'));
await box.uncheck();
const off = await p.evaluate(() => localStorage.getItem('r0-strict'));
console.log(JSON.stringify({ defaultOff: !was, on, off, errors }));
await b.close();
