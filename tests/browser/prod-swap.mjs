// Production smoke for W7 (no wallet, nothing signed or sent, no chat): a typed swap request gets a real quote from
// Uniswap v3 on Base Sepolia through the r0 relay; signing stays impossible without a connected browser wallet.
// Usage: node tests/browser/prod-swap.mjs [appUrl] [outDir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const out = process.argv[3] ?? '/tmp/r0-prod-swap';
(await import('node:fs')).mkdirSync(out, { recursive: true });
const b = await chromium.launch();
try {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  const errors = [], direct = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('request', (q) => { if (q.url().includes('/chain/') || q.url().includes('sepolia.base.org')) direct.push(q.url()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText(/Start without a lock|Device key only/).first().click();
  await p.getByRole('textbox', { name: 'Message' }).fill('buy 1 USDC of ETH');
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  const sheet = p.getByRole('dialog', { name: 'Swap (test network)' });
  // W-trade-easy: the short card, a real quote, no wallet: Create wallet offered, Buy disabled, Details closed.
  await sheet.locator('.swap-short').getByText(/^1 USDC → about [0-9.]+ ETH$/).waitFor({ timeout: 45000 });
  const t = await sheet.innerText();
  assert.match(t, /To trade, you need a wallet/);
  assert.match(t, /Trades are public on Base\./);
  assert.ok(await sheet.getByRole('button', { name: 'Create wallet' }).isVisible());
  assert.ok(await sheet.getByRole('button', { name: 'Buy', exact: true }).isDisabled());
  assert.equal(await sheet.getByText(/^Quotes come from Uniswap v3/).isVisible(), false, 'Details open by default');
  // W-trade-easy (7): the real Chainlink ETH / USD feed on Base, read through the relay: the test pool is not a market
  // price, so a note is expected when they differ by more than 3%; either way the page must not say it could not compare.
  await p.waitForTimeout(4000);
  const t2 = await sheet.innerText();
  assert.doesNotMatch(t2, /no fresh price from a second source/);
  if (/Price check: /.test(t2)) assert.match(t2, /Price check: this pool prices 1 ETH at about [0-9,.]+ USD, [0-9.]+% away from [0-9,.]+ USD on Chainlink's ETH \/ USD feed\. Test tokens have no value/);
  console.log('price note:', (t2.match(/Price check: [^\n]*/) ?? ['none (within 3%)'])[0]);
  await p.screenshot({ path: `${out}/prod-wtrade-easy-390.png`, fullPage: true, caret: 'initial' });
  // W-trade-chat: typed orders on Send open the card and never reach the model; questions show nothing.
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  const box = p.getByRole('textbox', { name: 'Message' });
  await box.fill('should i buy eth?');
  await p.waitForTimeout(800);
  assert.equal(await p.locator('.swap-chip').count(), 0, 'a question showed a trade chip');
  await box.fill('2 dolarlik eth al');
  await p.locator('.swap-chip').getByText(/swap of 2 USDC for ETH/).waitFor();
  await box.press('Control+Enter'); // NIGHT-1n: Return is a new line on a touch phone
  await sheet.locator('.swap-short').getByText(/^2 USDC → about [0-9.]+ ETH$/).waitFor({ timeout: 45000 });
  await sheet.getByText('Dollars are paid in USDC.').waitFor();
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  await box.fill('sell half my usdc');
  await p.locator('.swap-ask').getByText('Sell half of your USDC for which token?').waitFor();
  await box.press('Control+Enter'); // NIGHT-1n: Return is a new line on a touch phone
  await p.getByText(/Nothing was sent to the model/).first().waitFor();
  assert.equal(await p.locator('.msg.user').count(), 0, 'an order reached the chat');
  await p.screenshot({ path: `${out}/wtrade-chat-prod-ask-390.png`, caret: 'initial' });
  assert.equal(await p.locator('.page-watch').count(), 0);
  assert.deepEqual(direct, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, quote: t.match(/Quote: [^\n]*/)?.[0] }));
} catch (e) { console.error(e); process.exitCode = 1; } finally { await b.close(); }
