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
  await p.getByText(/Start without a lock|Device key only/).first().click();
  await p.locator('.badge').filter({ hasText: /Verified|Partly/ }).waitFor({ timeout: 60000 });
  await p.getByRole('textbox', { name: 'Message' }).fill('buy 10 usd of eth');
  await p.locator('.send').click();
  const sheet = p.getByRole('dialog', { name: 'Swap (test network)' });
  await sheet.getByRole('button', { name: 'Create wallet' }).waitFor();
  const t = await sheet.innerText();
  assert.doesNotMatch(t, /\bsoon\b/i);
  // K1-wen (2): two short lines on the card; what happens when the passkey is lost, and who sees what, under "How this works"
  assert.match(t, /(Face ID|A passkey) opens a Base Account\.\nCoinbase runs it, r0 never has the key\./);
  await sheet.locator('.wallet-how summary').click();
  await sheet.getByText(/If you lose the passkey and its sync, you lose access to this wallet and what is in it\. r0 cannot restore it, because r0 never has the key/).waitFor();
  await sheet.getByText(/Coinbase sees this wallet, and its window sees your IP address\./).waitFor();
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
