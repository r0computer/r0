// W-wallet-create production smoke at iPhone width; creates nothing. A typed order opens the card without a wallet:
// "Create wallet" first, the two plain lines, no "soon". Tapping it opens Coinbase Wallet's real window at
// keys.coinbase.com (from the tap, so no pop-up block); the test closes that window at once (no account is made) and
// the card says nothing was signed. Usage: node tests/browser/prod-basetrade.mjs [url] [outDir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const out = process.argv[3] ?? '/tmp/r0-prod-basetrade';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Verified|Partly/ }).waitFor({ timeout: 60000 });
  await p.getByRole('textbox', { name: 'Message' }).fill('buy 10 usd of eth');
  await p.locator('.send').click();
  const sheet = p.getByRole('dialog', { name: 'Swap (test network)' });
  await sheet.getByRole('button', { name: 'Create wallet' }).waitFor();
  const t = await sheet.innerText();
  assert.doesNotMatch(t, /\bsoon\b/i);
  assert.match(t, /if you lose that, r0 cannot help/); assert.match(t, /Coinbase sees this wallet, and its window sees your IP address/);
  await sheet.getByRole('button', { name: 'I already have a wallet' }).waitFor();
  await p.screenshot({ path: `${out}/prod-basetrade-390.png`, caret: 'initial' });
  const [win] = await Promise.all([ctx.waitForEvent('page'), sheet.getByRole('button', { name: 'Create wallet' }).click()]);
  assert.equal(new URL(win.url()).origin, 'https://keys.coinbase.com');
  await win.waitForLoadState('domcontentloaded').catch(() => {});
  await win.close();
  await sheet.getByText('The Coinbase Wallet window was closed. Nothing was signed.').waitFor({ timeout: 15000 });
  await sheet.getByRole('button', { name: 'Create wallet' }).waitFor();
  console.log(JSON.stringify({ ok: true, window: new URL(win.url()).origin }));
} finally { await b.close(); }
