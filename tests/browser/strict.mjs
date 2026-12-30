// Item 37: strict mode re-checks the enclave before every message (fresh nonce: relay traffic for each message even
// within the 10-minute reuse window) and refuses to send unless the result is fully verified. In demo mode that means
// every message is refused, with the reason, and no credit is spent.
// usage: node tests/browser/strict.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
let relay = 0;
p.on('request', (r) => { if (r.url().includes('/api/relay')) relay++; });
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await new Promise((r) => setTimeout(r, 3000)); // let start-up checks settle
// normal mode: a message reuses the recent check
const credits = async () => (await p.locator('.credits, [aria-label*="credit" i]').first().innerText().catch(() => '')).trim();
await p.locator('textarea').fill('First message, normal mode');
await p.locator('.send').click();
await p.locator('.receipt-act:not(.r-wait)').first().waitFor({ timeout: 40000 });
// turn strict mode on
await p.evaluate(() => localStorage.setItem('r0-strict', '1'));
const before = relay;
const c0 = await credits();
await p.locator('textarea').fill('Second message, strict mode');
await p.locator('.send').click();
await p.getByText(/Strict mode: not every check passed \(this is a simulated \(demo\) enclave\)/).first().waitFor({ timeout: 40000 });
const used = relay - before;
if (used < 1) fail('strict mode did not run a fresh check');
const c1 = await credits();
if (c0 && c1 && c0 !== c1) fail(`credits changed: ${c0} -> ${c1}`);
await p.screenshot({ path: `${out}/strict-refused.png` });
// the setting is on the settings screen
const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click();
await settingsPage(p, 'Check before every message'); // APP-look: a row of Settings; its page holds the checkbox
const box = p.getByLabel(/Check the enclave again before every message/);
await box.waitFor({ timeout: 10000 });
if (!(await box.isChecked())) fail('setting not shown as on');
await box.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/strict-setting.png` });
await box.uncheck();
if (await p.evaluate(() => localStorage.getItem('r0-strict'))) fail('turning it off did not stick');
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, relayRequestsForStrictMessage: used, settingToggles: true }));
await b.close();
