// E2E (demo stack): MAIN-test (1), the owner's one-device preview of Base mainnet swaps. Mainnet trades are off for
// everyone; the link #/trade-preview/<token> turns them on for this browser only (the gateway publishes only the
// token's SHA-256), is taken out of the address bar at once, and #/trade-preview/off turns it off again. Another
// browser (another device) still sees the test network. No node is reached: R0_RPC_BASE points to a closed port.
//   R0_TRADE_PREVIEW_TOKEN=tp_demo_token_0123456789abcdef R0_RPC_BASE=http://127.0.0.1:9 R0_RPC_BASE_SEPOLIA=http://127.0.0.1:9 bash scripts/demo-stack.sh start
// Usage: node tests/browser/tradepreview.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-tradepreview';
const TOKEN = process.env.R0_TRADE_PREVIEW_TOKEN ?? 'tp_demo_token_0123456789abcdef';
fs.mkdirSync(out, { recursive: true });

const b = await chromium.launch();
const errors = [];
async function device() {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(String(e)));
  return p;
}
async function start(p, hash = '') {
  await p.goto(url + hash);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
}
const chip = async (p, re) => { const box = p.getByRole('textbox', { name: 'Message' }); await box.fill(''); await box.fill('buy 100 USDC of PEPE'); await p.locator('.swap-chip').getByText(re).waitFor(); await box.fill(''); };
try {
  const cfg = await (await fetch(url + 'api/config')).json();
  assert.ok(!cfg.tradeMainnet, 'mainnet trades are open on this stack');
  assert.match(cfg.tradePreview, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(cfg).includes(TOKEN), 'the token itself is in the config');

  const p = await device();
  await start(p);
  await chip(p, /not on r0's list for Base Sepolia/); // test network
  // The owner opens the preview link: the address bar no longer holds the token, the chip is on Base
  await p.goto(url + '#/trade-preview/' + TOKEN);
  await p.waitForFunction(() => !location.hash.includes('trade-preview'));
  assert.equal(new URL(p.url()).hash, '#/');
  await p.reload();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await chip(p, /not on r0's list for Base \(ETH, USDC, cbBTC, cbETH and AERO\)/);
  const box = p.getByRole('textbox', { name: 'Message' });
  await box.fill('buy 20 USDC of ETH');
  await p.locator('.swap-chip').getByText(/on Base\. Real funds/).waitFor();
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  const sheet = p.getByRole('dialog', { name: 'Swap on Base' });
  await sheet.getByText(/Owner preview: Base mainnet swaps are on for this device only/).waitFor();
  await sheet.getByText(/Base mainnet: real funds/).waitFor();
  await p.screenshot({ path: `${out}/trade-preview-390.png`, fullPage: true, caret: 'initial' });
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });

  // Another device without the link: still the test network
  const q = await device();
  await start(q);
  await chip(q, /not on r0's list for Base Sepolia/);

  // A wrong token does nothing; off turns it off
  await q.goto(url + '#/trade-preview/wrong_token_0123456789abcdef');
  await q.waitForFunction(() => !location.hash.includes('trade-preview'));
  await q.reload(); await q.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await chip(q, /not on r0's list for Base Sepolia/);
  await p.goto(url + '#/trade-preview/off');
  await p.waitForFunction(() => !location.hash.includes('trade-preview'));
  await p.reload(); await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await chip(p, /not on r0's list for Base Sepolia/);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true }));
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); }
