// Production smoke for W7 (no wallet, nothing signed or sent, no chat): a typed swap request gets a real quote from
// Uniswap v3 on Base Sepolia through the r0 relay; signing stays impossible without a connected browser wallet.
// Usage: node tests/browser/prod-swap.mjs [appUrl]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const b = await chromium.launch();
try {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  const errors = [], direct = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('request', (q) => { if (q.url().includes('/chain/') || q.url().includes('sepolia.base.org')) direct.push(q.url()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.getByRole('textbox', { name: 'Message' }).fill('buy 1 USDC of ETH');
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  const sheet = p.getByRole('dialog', { name: 'Swap (test network)' });
  await sheet.getByText(/^Quote: 1 USDC for about/).waitFor({ timeout: 45000 });
  const t = await sheet.innerText();
  assert.match(t, /Connect a browser wallet in Account to sign/);
  assert.ok(await sheet.getByRole('button', { name: /Sign in my wallet/ }).isDisabled());
  assert.deepEqual(direct, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, quote: t.match(/Quote: [^\n]*/)?.[0] }));
} catch (e) { console.error(e); process.exitCode = 1; } finally { await b.close(); }
