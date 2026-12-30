// E2E (demo stack): W1 wallet insight. The user enters an address; the app reads public chain data only through the
// r0 relay (never straight from the browser to a node), attaches a plain report, and it reaches the (simulated)
// enclave inside the encrypted message. Read-only: only read methods reach the node.
// The demo gateway must point at this test's fake node:
//   R0_RPC_BASE=http://127.0.0.1:18545 R0_RPC_ETHEREUM=http://127.0.0.1:18545/eth bash scripts/demo-stack.sh start
// Usage: node tests/browser/wallet.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { tool } from './_look.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-wallet';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const OWNER = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const PHISH = '0x' + 'bb'.repeat(20);
const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const methods = new Set();
let nodeHits = 0;

// Fake Base node: 1.5 ETH, 250 USDC, an active USDC approval to a plain address. Ethereum: a node error.
const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    nodeHits++;
    const calls = JSON.parse(b);
    const eth = req.url === '/eth';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(calls.map((c) => {
      methods.add(c.method);
      const r = (result) => ({ jsonrpc: '2.0', id: c.id, result });
      if (eth) return { jsonrpc: '2.0', id: c.id, error: { message: 'node offline' } };
      switch (c.method) {
        case 'eth_blockNumber': return r('0x1c9c380');
        case 'eth_getBalance': return r('0x' + (15n * 10n ** 17n).toString(16));
        case 'eth_getTransactionCount': return r('0x7');
        case 'eth_getBlockByNumber': return r({ number: c.params[0], timestamp: '0x' + (Math.floor(Date.now() / 1000) - 11 * 86400).toString(16) });
        case 'eth_getCode': return r('0x');
        case 'eth_getLogs': return r(c.params[0].toBlock === '0x1c9c380' ? [{ address: USDC, blockNumber: '0x1', topics: ['0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925', pad(OWNER), pad(PHISH)] }] : []);
        case 'eth_call': {
          const { to, data } = c.params[0];
          if (data.startsWith('0x70a08231')) return r(to.toLowerCase() === USDC ? '0x' + (250_000_000).toString(16) : '0x0');
          if (data.startsWith('0xdd62ed3e')) return r(data.endsWith(PHISH.slice(2)) ? '0x' + (5_000_000).toString(16) : '0x' + '0'.repeat(64));
        }
      }
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected' } };
    })));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [], direct = [];
const r = {};
try {
  for (const [name, viewport, touch] of [['desktop', { width: 1280, height: 820 }, false], ['mobile', { width: 390, height: 844 }, true]]) {
    const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    p.on('request', (q) => { if (q.url().includes(':18545') || q.url().includes('/chain/read') || q.url().includes('publicnode')) direct.push(q.url()); });
    await p.goto(url);
    await p.getByText('Skip intro').click();
    await p.getByText('Start without a lock').click();
    await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });

    await tool(p, 'Wallet'); // APP-look: plus > Wallet
    const sheet = p.getByRole('dialog', { name: 'Wallet' });
    await sheet.waitFor();
    await p.getByLabel('Address (Base and Ethereum)').fill(OWNER.replace('d8dA', 'd8DA'));
    await p.getByRole('button', { name: 'Read and attach' }).click();
    await p.getByText(/do not match its checksum/).waitFor();
    // NIGHT-2o: on the phone, the address as a QR scanner gives it (ethereum: link) with a zero-width space from a copy
    await p.getByLabel('Address (Base and Ethereum)').fill(name === 'mobile' ? `ethereum:\u200b${OWNER}@8453` : OWNER);
    await p.screenshot({ path: `${out}/w1-wallet-sheet-${name}.png` });
    const before = nodeHits;
    await p.getByRole('button', { name: 'Read and attach' }).click();
    await sheet.waitFor({ state: 'detached', timeout: 30000 });
    assert.ok(nodeHits > before, 'the fake node was not asked');
    const chip = p.locator('.doc-chip');
    await chip.getByText('wallet 0xd8dA…6045').waitFor();
    assert.match(await chip.innerText(), /Base \(Ethereum not read\) · 1 active approval found · 2 flags/);
    assert.match(await chip.innerText(), /read through r0's relay/);
    assert.match(await p.locator('textarea').inputValue(), /^Explain this wallet/);
    await p.screenshot({ path: `${out}/w1-wallet-attached-${name}.png` });

    // Focus is back in the message box, so Enter sends the question with the report
    await p.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    await p.keyboard.press('Control+Enter');
    await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
    // The prompt guard did not stop the report (the user chose to share the address) ...
    assert.equal(await p.locator('#guard-msg').count(), 0);
    // ... and the simulated enclave got it as an attached document, through the relay
    assert.match(await p.locator('.msg.assistant').last().innerText(), /and an attached document/);
    r[name] = 'ok';
    await ctx.close();
  }
  assert.deepEqual([...methods].sort(), ['eth_blockNumber', 'eth_call', 'eth_getBalance', 'eth_getBlockByNumber', 'eth_getCode', 'eth_getLogs', 'eth_getTransactionCount']);
  assert.deepEqual(direct, [], 'the browser called a node or the chain route directly');
  assert.deepEqual(errors.filter((e) => !/favicon/.test(e)), []);
  console.log(JSON.stringify({ ok: true, ...r, nodeMethods: [...methods].length }));
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); node.close(); }
