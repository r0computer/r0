// Production smoke (no chat, no credits): the Wallet sheet reads a well-known public address through the real relay
// and real public nodes, and attaches the report. Usage: node tests/browser/prod-wallet.mjs [appUrl] [outDir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const out = process.argv[3] ?? '/tmp/r0-prod-wallet';
fs.mkdirSync(out, { recursive: true });
const ADDR = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'; // a widely published public address
const b = await chromium.launch();
try {
  const p = await (await b.newContext({ viewport: { width: 1280, height: 820 } })).newPage();
  const direct = [];
  p.on('request', (q) => { if (q.url().includes('/chain/read') || q.url().includes('publicnode')) direct.push(q.url()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText(/Start without a lock|Device key only/).first().click();
  await p.getByRole('button', { name: 'Wallet', exact: true }).click();
  await p.getByLabel('Address (Base and Ethereum)').fill(ADDR);
  await p.getByRole('button', { name: 'Read and attach' }).click();
  const chip = p.locator('.doc-chip');
  await chip.waitFor({ timeout: 60000 });
  const t = await chip.innerText();
  assert.match(t, /Base/);
  assert.match(t, /wallet vitalik\.eth/); // W4: real ENS name, checked both ways through the relay
  await p.screenshot({ path: `${out}/prod-wallet.png` });
  assert.deepEqual(direct, [], 'browser reached a node or the chain route outside the relay');
  console.log(JSON.stringify({ ok: true, chip: t.split('\n')[0] }));
} catch (e) { console.error(e); process.exitCode = 1; } finally { await b.close(); }
