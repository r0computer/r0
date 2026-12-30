// E2E (demo stack), NIGHT-2e: the test-network swap when the phone wallet speeds up or cancels a pending transaction.
// Both give the transaction a new hash, so the hash the card knows never gets a receipt. The card must notice that the
// account's nonce was used and judge the step by what it did (the allowance, the ETH arriving), say so plainly, and
// bring Buy back after a cancel. Before NIGHT-2e it waited 3 minutes and said "No confirmation".
//   R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545 R0_RPC_BASE=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// Usage: node tests/browser/txreplace.mjs <appUrl> <outDir>   (R0_BROWSER=webkit R0_DEVICE=iphone for WebKit iPhone)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionResult, parseAbi, toFunctionSelector } from 'viem';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-txreplace';
fs.mkdirSync(out, { recursive: true });
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const QUOTER = '0xc5290058841028f1614f3a6f0f5816cad0df5e27', USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256 gasEstimate)']);
const QO = parseAbi(['function quoteExactOutputSingle((address tokenIn,address tokenOut,uint256 amount,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountIn,uint160,uint32,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
const FEED = { '0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70': 'ETH', '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b': 'USDC' };
const AGG = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const feedAnswer = (usd) => encodeFunctionResult({ abi: AGG, functionName: 'latestRoundData', result: [1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(Math.floor(Date.now() / 1000) - 60), 1n] });
const FEED_USD = { ETH: 1500, USDC: 1 };

// The chain as this fake node sees it: each transaction the fake wallet sends is reported here with how it ends.
const S = { allowance: 0n, eth: 10n ** 18n, sent: 0, txs: new Map() };
function landTx(t) {
  if (t.data.startsWith('0x095ea7b3')) S.allowance = BigInt('0x' + t.data.slice(74));
  else S.eth += 10n ** 16n; // the trade: ETH arrives
}
const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    const calls = JSON.parse(b);
    res.end(JSON.stringify(calls.map((c) => {
      const r = (result) => ({ jsonrpc: '2.0', id: c.id, result });
      if (c.method === 'eth_gasPrice') return r('0xf4240');
      if (c.method === 'eth_getBalance') return r('0x' + S.eth.toString(16));
      if (c.method === 'eth_getTransactionCount') return r('0x' + S.sent.toString(16));
      if (c.method === 'eth_getTransactionReceipt') { const t = S.txs.get(c.params[0].toLowerCase()); return r(t && t.how === 'normal' ? { status: '0x1', transactionHash: c.params[0] } : null); }
      if (c.method === 'eth_getTransactionByHash') { const t = S.txs.get(c.params[0].toLowerCase()); return r(t ? { hash: c.params[0], from: ME, to: t.to, value: '0x0', input: t.data, nonce: '0x' + t.nonce.toString(16), blockNumber: null, chainId: '0x14a34' } : null); }
      if (c.method === 'eth_call') {
        const { to, data } = c.params[0];
        if (to.toLowerCase() === QUOTER && data.startsWith(toFunctionSelector(QO[0]))) { const p = decodeFunctionData({ abi: QO, data }).args[0]; return p.fee === 500 ? r(encodeFunctionResult({ abi: QO, functionName: 'quoteExactOutputSingle', result: [p.amount / (4n * 10n ** 8n), 0n, 1, 95000n] })) : { jsonrpc: '2.0', id: c.id, error: { message: 'execution reverted' } }; }
        if (to.toLowerCase() === QUOTER) { const p = decodeFunctionData({ abi: Q, data }).args[0]; return p.fee === 500 ? r(encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [p.amountIn * 4n * 10n ** 8n, 0n, 1, 90000n] })) : { jsonrpc: '2.0', id: c.id, error: { message: 'execution reverted' } }; }
        if (FEED[to.toLowerCase()]) return r(feedAnswer(FEED_USD[FEED[to.toLowerCase()]]));
        if (to.toLowerCase() === USDC) { const d = decodeFunctionData({ abi: ERC20, data }); return r(encodeFunctionResult({ abi: ERC20, functionName: d.functionName, result: d.functionName === 'allowance' ? S.allowance : 1000n * 10n ** 6n })); }
      }
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected ' + c.method } };
    })));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  // how the n-th transaction ends: 'normal' (mined), 'sped' (replaced, same effect), 'cancel' (replaced, no effect)
  let plan = [];
  await ctx.exposeFunction('__txSent', (hash, to, data) => {
    const how = plan.shift() ?? 'normal';
    const t = { to, data, how, nonce: S.sent++ };
    S.txs.set(hash.toLowerCase(), t);
    if (how !== 'cancel') landTx(t);
    return how;
  });
  await ctx.addInitScript(([me]) => {
    globalThis.__r0WalletWaitMs = 3000;
    const W = window.__wallet = { calls: [], chain: '0x14a34', acct: me };
    const code = (c, m) => Object.assign(new Error(m), { code: c });
    window.ethereum = { request: async ({ method, params }) => {
      W.calls.push({ method, params });
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [W.acct];
      if (method === 'eth_chainId') return W.chain;
      if (method === 'wallet_switchEthereumChain') { W.chain = params[0].chainId; return null; }
      if (method === 'eth_sendTransaction') {
        const hash = '0x' + (Date.now().toString(16) + String(W.calls.length)).padStart(64, '0');
        await window.__txSent(hash, params[0].to, params[0].data);
        return hash;
      }
      throw code(4200, 'unsupported ' + method);
    } };
  }, [ME]);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.getByRole('button', { name: 'Menu', exact: true }).click();
  await accountPage(p, 'Wallet');
  await (await walletBtn(p, 'Connect browser wallet')).click();
  await p.locator('.wallet-card').getByText(ME).waitFor();
  await p.keyboard.press('Escape');

  const box = p.getByRole('textbox', { name: 'Message' });
  const sheet = p.getByRole('dialog', { name: 'Swap (test network)' });
  const buy = sheet.locator('button', { hasText: /^Buy$/ });
  const tap = async () => { await buy.and(p.locator(':enabled')).waitFor({ timeout: 20000 }); await buy.click(); };
  const open = async () => {
    await box.fill('buy 100 USDC of ETH');
    await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
    await sheet.locator('.swap-short').waitFor({ timeout: 30000 });
  };
  const steps = () => sheet.locator('.swap-steps li').allInnerTexts();
  const close = async () => { await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' }); };

  // 1. the approval is sped up in the wallet: the card sees the allowance in place and asks for the trade
  S.allowance = 0n; plan = ['sped', 'normal'];
  await open();
  const t1 = Date.now();
  await tap();
  await sheet.getByText('Done. To swap again').waitFor({ timeout: 40000 }).catch(async (e) => { console.log('steps:', await steps(), await sheet.locator('.error').allInnerTexts()); throw e; });
  const s1 = await steps();
  console.log('1-approval-sped:', s1, `${Date.now() - t1} ms`);
  assert.match(s1[0], /confirmed · Your wallet replaced this transaction with a new one \(sped up or cancelled\)\. The approval is in place\./);
  assert.match(s1[1], /confirmed/);
  assert.ok(Date.now() - t1 < 40000);
  await p.screenshot({ path: `${out}/txreplace-1-approval-sped.png`, fullPage: true, caret: 'initial' });
  await close();

  // 2. the trade is cancelled in the wallet: nothing arrives; the card says so and Buy comes back
  S.allowance = 0n; plan = ['normal', 'cancel'];
  await open();
  await tap();
  const a2 = sheet.locator('.error[role=alert]').filter({ hasText: /replaced this transaction/ });
  await a2.waitFor({ timeout: 40000 }).catch(async (e) => { console.log('steps:', await steps(), await sheet.locator('.error').allInnerTexts()); throw e; });
  const m2 = await a2.innerText();
  console.log('2-trade-cancelled:', m2);
  assert.match(m2, /^Your wallet replaced this transaction with a new one \(sped up or cancelled\)\. The new one did not do this step \(it was probably a cancel\): nothing was swapped\. Tap Buy for a fresh quote if you still want it\.$/);
  const s2 = await steps();
  assert.match(s2[0], /confirmed/); assert.match(s2[1], /failed/);
  await buy.and(p.locator(':enabled')).waitFor({ timeout: 10000 });
  await p.screenshot({ path: `${out}/txreplace-2-trade-cancelled.png`, fullPage: true, caret: 'initial' });

  // 3. same card, tap Buy again; this time the trade is sped up: the ETH arrives, the swap is done
  plan = ['sped'];
  await tap();
  await sheet.getByText('Done. To swap again').waitFor({ timeout: 40000 }).catch(async (e) => { console.log('steps:', await steps(), await sheet.locator('.error').allInnerTexts()); throw e; });
  const s3 = await steps();
  console.log('3-trade-sped:', s3);
  assert.match(s3.at(-1), /confirmed · Your wallet replaced this transaction with a new one \(sped up or cancelled\)\. The tokens arrived\./);
  assert.equal(await sheet.locator('.error[role=alert]').count(), 0, 'an old error stayed on a finished swap');
  await p.screenshot({ path: `${out}/txreplace-3-trade-sped.png`, fullPage: true, caret: 'initial' });
  assert.deepEqual(errors, []);
  console.log('txreplace ok');
} finally { await b.close(); node.close(); }
