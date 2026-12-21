// E2E (demo stack): W5 address book. Add, edit and delete saved addresses in the Wallet sheet (encrypted vault); a
// saved address is a quick pick, its label names the wallet report and shows as "your label" in a transaction check;
// the note never leaves the vault (it is not in the message sent to the enclave). Chain reads go through the relay to
// this test's fake node:
//   R0_RPC_BASE=http://127.0.0.1:18545 R0_RPC_ETHEREUM=http://127.0.0.1:18545/eth R0_SOURCE_REGISTRY=http://127.0.0.1:18545/src bash scripts/demo-stack.sh start
// Usage: node tests/browser/addressbook.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-addressbook';
fs.mkdirSync(out, { recursive: true });
const A = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const NOTE = 'secretnote' + Math.random().toString(36).slice(2, 8);
const ok = { eth_blockNumber: '0x10', eth_getBalance: '0x0', eth_getTransactionCount: '0x0', eth_getCode: '0x', eth_getLogs: [], eth_call: '0x' };
const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/src/')) { res.end('{"match":null}'); return; }
    res.end(JSON.stringify(JSON.parse(b).map((c) => ({ jsonrpc: '2.0', id: c.id, result: ok[c.method] }))));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [], bodies = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('request', (q) => { const d = q.postData(); if (d) bodies.push(d); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.getByRole('button', { name: 'Wallet', exact: true }).click();
  const sheet = p.getByRole('dialog', { name: 'Wallet' });
  await sheet.getByRole('tab', { name: 'Address book' }).click();
  await p.getByText('No saved addresses yet.').waitFor();

  // Add: a typo in the checksum is refused, then saved.
  await p.getByRole('button', { name: 'Add an address' }).click();
  await p.getByLabel('Address', { exact: true }).fill(A.replace('d8dA', 'd8DA'));
  await p.getByLabel('Label').fill('Test wallet');
  await p.getByLabel('Note (stays on your devices)').fill(NOTE);
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await p.getByText(/do not match its checksum/).waitFor();
  await p.getByLabel('Address', { exact: true }).fill(A);
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await p.locator('.book-list li').filter({ hasText: 'Test wallet' }).waitFor();
  assert.match(await p.locator('.book-list').innerText(), new RegExp(NOTE));
  // Edit the label
  await p.getByRole('button', { name: 'Edit', exact: true }).click();
  await p.getByLabel('Label').fill('Cold wallet');
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await p.locator('.book-list li').filter({ hasText: 'Cold wallet' }).waitFor();
  await p.screenshot({ path: `${out}/w5-address-book-mobile.png` });

  // Check: the address tab opens with it; the report is named by the label.
  await p.getByRole('button', { name: 'Check', exact: true }).click();
  assert.equal(await p.getByLabel('Address (Base and Ethereum)').inputValue(), A);
  await p.getByRole('button', { name: /Cold wallet \(0xd8dA/ }).waitFor(); // quick pick
  await p.getByRole('button', { name: 'Read and attach' }).click();
  await sheet.waitFor({ state: 'detached', timeout: 30000 });
  await p.locator('.doc-chip').getByText('wallet Cold wallet').waitFor();

  // A transaction check names it as "your label".
  await p.getByRole('button', { name: 'Remove document' }).click();
  await p.getByRole('button', { name: 'Wallet', exact: true }).click();
  await sheet.getByRole('tab', { name: 'A transaction or signature' }).click();
  await p.getByLabel('Transaction or signature request').fill(JSON.stringify({ to: USDC, chainId: 8453, data: '0xa9059cbb' + A.slice(2).toLowerCase().padStart(64, '0') + '1'.padStart(64, '0') }));
  await p.getByRole('button', { name: 'Check on this device' }).click();
  await p.locator('.tx-result').getByText('(your label)').waitFor({ timeout: 30000 });
  assert.match(await p.locator('.tx-addrs').innerText(), new RegExp(`recipient ${A} · Cold wallet`, 'i')); // the full address, not a short form
  assert.equal(await p.locator('.tx-flags .flag-danger', { hasText: 'looks like your saved address' }).count(), 0);
  // Address poisoning: same first and last characters as the saved address, but another one.
  const fake = A.slice(0, 6).toLowerCase() + '0'.repeat(32) + A.slice(-4);
  const reqBox = p.getByLabel('Transaction or signature request');
  const real = await reqBox.inputValue();
  assert.ok(real.toLowerCase().includes(A.slice(2).toLowerCase()));
  await reqBox.fill(real.replace(new RegExp(A.slice(2), 'i'), fake.slice(2)));
  await p.getByRole('button', { name: 'Check on this device' }).click();
  await p.locator('.tx-flags .flag-danger', { hasText: 'looks like your saved address "Cold wallet"' }).waitFor({ timeout: 30000 });
  await p.locator('.tx-result').scrollIntoViewIfNeeded();
  assert.equal(await p.locator('.tx-flags').evaluate((e) => e.scrollWidth <= e.clientWidth), true, 'an address in the warning runs off the screen');
  await p.screenshot({ path: `${out}/w5-lookalike.png` });
  await reqBox.fill(real);
  await p.getByRole('button', { name: 'Check on this device' }).click();
  await p.locator('.tx-addrs').waitFor({ timeout: 30000 });

  // Delete (with confirmation).
  await sheet.getByRole('tab', { name: 'Address book' }).click();
  await p.getByRole('button', { name: 'Delete Cold wallet' }).click();
  await p.getByRole('button', { name: 'Delete', exact: true }).click();
  await p.getByText('No saved addresses yet.').waitFor();

  // The note never left the device (relay bodies are encrypted anyway; this also catches any plain request).
  assert.ok(!bodies.some((x) => x.includes(NOTE)), 'the note was sent');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true }));
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); node.close(); }
