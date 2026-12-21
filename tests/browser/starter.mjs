// U-starter: "Explain how you know which model answered me" opens a local card; no request carries a message and no
// credit is spent. Its buttons open the verification sheet and, once an answer exists, the last receipt.
// usage: node tests/browser/starter.mjs <app url> <out dir> [--no-send]   (--no-send: production, stops before sending)
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
const posts = [];
p.on('request', (r) => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname); });
await p.goto(url);
await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 }).catch(() => {});
await p.waitForTimeout(1000);
const bal0 = await p.locator('.empty .small.muted').filter({ hasText: 'balance' }).innerText();
const before = posts.length;
const starter = p.getByRole('button', { name: 'Explain how you know which model answered me' });
await starter.click();
const card = p.getByRole('region', { name: 'How r0 knows which model answered' });
await card.waitFor({ timeout: 5000 });
if (await starter.getAttribute('aria-expanded') !== 'true') fail('starter not marked expanded');
if (await p.locator('textarea').inputValue()) fail('starter text was put into the message box');
await card.getByText(/No receipt on this device yet/).waitFor({ timeout: 5000 });
await p.waitForTimeout(800);
if (posts.length !== before) fail('card sent requests: ' + posts.slice(before).join(','));
const bal1 = await p.locator('.empty .small.muted').filter({ hasText: 'balance' }).innerText();
if (bal0 !== bal1) fail(`balance changed: ${bal0} -> ${bal1}`);
await card.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/u-starter-card.png`, fullPage: false, caret: 'initial' });
await card.getByRole('button', { name: /Open the checks for/ }).click();
await p.getByRole('dialog').getByText(/Verification|Demo mode/).first().waitFor({ timeout: 5000 });
await p.keyboard.press('Escape');
if (process.argv.includes('--no-send')) { if (errors.length) fail('page errors'); console.log(JSON.stringify({ ok: true, sent: 0 })); await b.close(); process.exit(0); }
// one answer, then a new chat: the card offers that receipt
await p.locator('textarea').fill('Short test for the starter card');
await p.locator('.send').click();
await p.locator('.meta button.link').first().waitFor({ timeout: 40000 });
await p.waitForTimeout(800);
await p.getByRole('button', { name: /New chat/ }).first().click().catch(async () => { await p.locator('.burger, [aria-label="Menu"]').first().click(); await p.getByRole('button', { name: /New chat/ }).first().click(); });
await p.getByRole('button', { name: 'Explain how you know which model answered me' }).click();
await card.getByRole('button', { name: 'Show my last receipt' }).click({ timeout: 10000 });
await p.getByRole('dialog').getByText(/receipt/i).first().waitFor({ timeout: 5000 });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, posts: posts.length - before, balance: bal1 }));
await b.close();
