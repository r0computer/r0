// E2E (demo stack): W7 swap from chat on Base Sepolia. The draft "buy 100 USDC of ETH" (the user's own words) shows a
// chip; the quote is read through r0's relay from this test's fake Base Sepolia node; the card needs a per-trade
// limit; signing goes to the user's (fake) browser wallet: switch to Base Sepolia, approve exactly 100 USDC, then the
// router call. Nothing is signed or sent by the app or the model. "Ask the model to explain" attaches the check.
//   R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// Usage: node tests/browser/swap.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionResult, parseAbi } from 'viem';
import { acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-swap';
fs.mkdirSync(out, { recursive: true });
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const QUOTER = '0xc5290058841028f1614f3a6f0f5816cad0df5e27', ROUTER = '0x94cc0aac535ccdb3c01d6787d6413c739ae12bc4', USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
const methods = new Set(); let receipts = 0;
const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    const calls = JSON.parse(b);
    res.end(JSON.stringify(calls.map((c) => {
      methods.add(c.method);
      const r = (result) => ({ jsonrpc: '2.0', id: c.id, result });
      if (c.method === 'eth_gasPrice') return r('0xf4240');
      if (c.method === 'eth_getTransactionReceipt') { receipts++; return r({ status: '0x1', transactionHash: c.params[0] }); }
      if (c.method === 'eth_call') {
        const { to, data } = c.params[0];
        if (to.toLowerCase() === QUOTER) { const p = decodeFunctionData({ abi: Q, data }).args[0]; return p.fee === 500 ? r(encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [p.amountIn * 4n * 10n ** 8n, 0n, 1, 90000n] })) : { jsonrpc: '2.0', id: c.id, error: { message: 'execution reverted' } }; }
        if (to.toLowerCase() === USDC) { const d = decodeFunctionData({ abi: ERC20, data }); return r(encodeFunctionResult({ abi: ERC20, functionName: d.functionName, result: d.functionName === 'allowance' ? 0n : 1000n * 10n ** 6n })); }
      }
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected ' + c.method } };
    })));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [], direct = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  // A fake browser wallet: records what the page asks; starts on Base mainnet to test the switch.
  await ctx.addInitScript((me) => {
    window.__wallet = { calls: [], chain: '0x2105' };
    window.ethereum = { request: async ({ method, params }) => {
      window.__wallet.calls.push({ method, params });
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [me];
      if (method === 'eth_chainId') return window.__wallet.chain;
      if (method === 'wallet_switchEthereumChain') { window.__wallet.chain = params[0].chainId; return null; }
      if (method === 'eth_sendTransaction') return '0x' + String(window.__wallet.calls.length).padStart(64, '0');
      throw new Error('unsupported ' + method);
    } };
  }, ME);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('request', (q) => { if (q.url().includes(':18545') || q.url().includes('/chain/') || q.url().includes('sepolia.base.org')) direct.push(q.url()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  // Connect the (fake) browser wallet in Account.
  await p.getByRole('button', { name: 'Menu', exact: true }).click();
  await acctItem(p, 'Account');
  await p.getByRole('button', { name: 'Connect browser wallet' }).click();
  await p.locator('.wallet-card').getByText(ME).waitFor();
  await p.keyboard.press('Escape');

  const box = p.getByRole('textbox', { name: 'Message' });
  await box.fill('buy 100 USDC of PEPE');
  await p.locator('.swap-chip').getByText(/Only ETH and USDC/).waitFor();
  await box.fill('buy 100 USDC of ETH');
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  const sheet = p.getByRole('dialog', { name: 'Swap (test network)' });
  await sheet.locator('.swap-card').waitFor({ timeout: 30000 });
  const card = await sheet.locator('.swap-card').innerText();
  assert.match(card, /You pay\s+100 USDC/);
  assert.match(card, /You receive \(quoted\)\s+0\.04 ETH/);
  assert.match(card, /Pool fee\s+0\.05%/);
  assert.match(card, /Approve exactly 100 USDC/);
  const signBtn = sheet.getByRole('button', { name: /Sign in my wallet \(2 transactions\)/ });
  assert.ok(await signBtn.isDisabled(), 'sign enabled without a cap');
  await sheet.getByText('Set your per-trade limit first.').waitFor();
  await p.getByLabel('Per-trade limit (USDC)').fill('50');
  await sheet.getByRole('button', { name: 'Set' }).click();
  await sheet.getByText(/above your per-trade limit of 50 USDC/).waitFor();
  assert.ok(await signBtn.isDisabled(), 'sign enabled above the cap');
  await p.getByLabel('Per-trade limit (USDC)').fill('200');
  await sheet.getByRole('button', { name: 'Change' }).click();
  await sheet.getByText(/signing will ask it to switch/).waitFor();
  await sheet.locator('button:enabled', { hasText: 'Sign in my wallet' }).waitFor({ timeout: 10000 });
  await p.screenshot({ path: `${out}/w7-swap-card-mobile.png`, fullPage: true });
  const sentBefore = await p.evaluate(() => window.__wallet.calls.filter((c) => c.method === 'eth_sendTransaction').length);
  assert.equal(sentBefore, 0, 'something was sent before the user signed');

  await signBtn.evaluate((b) => { b.click(); b.click(); }); // a double click is one swap
  await sheet.locator('.swap-steps li.st-done').nth(1).waitFor({ timeout: 30000 });
  const calls = await p.evaluate(() => window.__wallet.calls);
  const sends = calls.filter((c) => c.method === 'eth_sendTransaction').map((c) => c.params[0]);
  assert.ok(calls.some((c) => c.method === 'wallet_switchEthereumChain' && c.params[0].chainId === '0x14a34'), 'no switch to Base Sepolia');
  assert.equal(sends.length, 2);
  assert.equal(sends[0].to.toLowerCase(), USDC);
  const ap = decodeFunctionData({ abi: ERC20, data: sends[0].data });
  assert.equal(ap.functionName, 'approve');
  assert.equal(ap.args[0].toLowerCase(), ROUTER);
  assert.equal(ap.args[1], 100_000_000n, 'approval is not the exact amount');
  assert.equal(sends[1].to.toLowerCase(), ROUTER);
  assert.ok(sends.every((s) => s.from === ME && s.chainId === '0x14a34'));
  assert.ok(receipts >= 2, 'transactions not followed through the relay');
  await sheet.getByText('Done. To swap again').waitFor();
  assert.ok(await signBtn.isDisabled(), 'a finished swap can be signed again');
  await p.screenshot({ path: `${out}/w7-swap-done-mobile.png`, fullPage: true });

  await sheet.getByRole('button', { name: 'Ask the model to explain' }).click();
  await sheet.waitFor({ state: 'detached' });
  await p.locator('.doc-chip').getByText('swap check').waitFor();
  assert.match(await p.getByRole('textbox', { name: 'Message' }).inputValue(), /^What does this do if I sign it/);
  await p.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
  await p.keyboard.press('Enter');
  await p.locator('.msg.assistant').first().waitFor({ timeout: 60000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  assert.match(await p.locator('.msg.assistant').last().innerText(), /and an attached document/);
  assert.deepEqual([...methods].sort(), ['eth_call', 'eth_gasPrice', 'eth_getTransactionReceipt']);
  assert.deepEqual(direct, [], 'the browser called a node or the chain route directly');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, sends: sends.length }));
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); node.close(); }
