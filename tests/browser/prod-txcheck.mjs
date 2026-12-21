// Production smoke for W2 (sends no chat message, spends no credits): decode an unlimited USDC approval to a plain
// address on the live app, with the real relay, Base node and source registry.
// Usage: node tests/browser/prod-txcheck.mjs [appUrl]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const pad = (a) => a.slice(2).toLowerCase().padStart(64, '0');
const REQ = JSON.stringify({ to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', chainId: 8453, data: '0x095ea7b3' + pad('0x' + 'bb'.repeat(20)) + 'f'.repeat(64) });
const b = await chromium.launch();
try {
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.getByRole('button', { name: 'Wallet', exact: true }).click();
  await p.getByRole('tab', { name: 'A transaction or signature' }).click();
  await p.getByLabel('Transaction or signature request').fill(REQ);
  await p.getByRole('button', { name: 'Check on this device' }).click();
  const t = await p.locator('.tx-result').innerText({ timeout: 45000 });
  assert.match(t, /approve · 1 danger · 1 caution/);
  assert.doesNotMatch(t, /Address checks missing/);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, summary: t.split('\n')[0] }));
} catch (e) { console.error(e); process.exitCode = 1; } finally { await b.close(); }
