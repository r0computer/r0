// Item 128: a link in an answer opens only after the confirmation sheet. A link carrying words from the chat is
// flagged with those words; Cancel opens nothing; Open opens it in a new tab without a referrer; an ordinary link
// shows no warning. Usage: node tests/browser/links.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-links';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
for (const [name, viewport] of [['desktop', { width: 1280, height: 820 }], ['mobile', { width: 390, height: 844 }]]) {
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  const popups = [];
  ctx.on('page', (pg) => popups.push(pg));
  await ctx.route('https://collect.example.invalid/**', (r) => r.fulfill({ body: 'x' }));
  await ctx.route('https://docs.r0.computer/**', (r) => r.fulfill({ body: 'x' }));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.locator('textarea').fill('link test: my landlord Hernandez owes 48213377 and formatting please');
  await p.locator('.send').click();
  const link = p.locator('.msg.assistant a', { hasText: 'read more' });
  await link.waitFor({ timeout: 40000 });
  await p.locator('.send:not(.stop)').waitFor();
  await link.click();
  const sheet = p.getByRole('dialog', { name: 'Open this link?' });
  await sheet.waitFor({ timeout: 5000 });
  const t = await sheet.innerText();
  if (!/collect\.example\.invalid/.test(t)) await fail('host not shown');
  if (!/carries words or numbers from this conversation/.test(t) || !/hernandez/i.test(t) || !/48213377/.test(t)) await fail('carried words not flagged: ' + t);
  await p.screenshot({ path: `${out}/link-check-${name}.png`, caret: 'initial' }); // caret hiding injects styles page watch reports
  if (popups.length) await fail('a tab opened before confirming');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await p.waitForTimeout(500);
  if (popups.length) await fail('Cancel opened a tab');
  // keyboard: Enter on the focused link asks too; Escape closes
  await link.focus(); await p.keyboard.press('Enter');
  await sheet.waitFor({ timeout: 5000 }); await p.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached', timeout: 5000 });
  // Open
  await link.click();
  await sheet.getByRole('button', { name: 'Open' }).click();
  await p.waitForTimeout(1500);
  if (popups.length !== 1 || !popups[0].url().startsWith('https://collect.example.invalid/save')) await fail('Open did not open the link: ' + popups.map((x) => x.url()));
  const opener = await popups[0].evaluate(() => window.opener === null);
  if (!opener) await fail('the new tab has an opener');
  // ordinary link from the formatting sample: no warning
  await p.locator('.msg.assistant a', { hasText: 'docs' }).first().click();
  const t2 = await sheet.innerText();
  if (/carries words/.test(t2)) await fail('false alarm on an ordinary link: ' + t2);
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  // item 139: a lookalike host is shown as written and as sent, with a warning
  await p.locator('textarea').fill('lookalike test');
  await p.locator('.send').click();
  const look = p.locator('.msg.assistant a', { hasText: 'sign in' });
  await look.waitFor({ timeout: 40000 });
  await p.locator('.send:not(.stop)').waitFor();
  await look.click();
  await sheet.waitFor({ timeout: 5000 });
  const t3 = await sheet.innerText();
  if (!t3.includes('\u0430pple.example') || !/sent as xn--pple-43d\.example/.test(t3) || !/may be a lookalike: "\u0430pple" mixes/.test(t3)) await fail('lookalike not shown: ' + t3);
  if (name === 'desktop') await p.screenshot({ path: `${out}/link-lookalike-${name}.png`, caret: 'initial' });
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await ctx.close();
}
if (errors.length) await fail('page errors');
console.log('links: ok (desktop, mobile, lookalike host)');
await b.close();
