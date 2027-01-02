// E2E (demo stack): W7 swap from chat on Base Sepolia. The draft "buy 100 USDC of ETH" (the user's own words) shows a
// chip; the quote is read through r0's relay from this test's fake Base Sepolia node; W-trade-easy: the short card
// (big line, at least, fee, network, one Buy button, Details closed), the per-trade limit from Settings asked once on
// the card; signing goes to the user's (fake) browser wallet: switch to Base Sepolia, approve exactly 100 USDC, then the
// router call. Nothing is signed or sent by the app or the model. "Ask the model to explain" attaches the check.
//   R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545 R0_RPC_BASE=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// Usage: node tests/browser/swap.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionResult, parseAbi, toFunctionSelector } from 'viem';
import { acctItem, accountPage, walletBtn, settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-swap';
fs.mkdirSync(out, { recursive: true });
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const QUOTER = '0xc5290058841028f1614f3a6f0f5816cad0df5e27', ROUTER = '0x94cc0aac535ccdb3c01d6787d6413c739ae12bc4', USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256 gasEstimate)']);
const QO = parseAbi(['function quoteExactOutputSingle((address tokenIn,address tokenOut,uint256 amount,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountIn,uint160,uint32,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
// W-trade-easy (7): Chainlink feeds on Base (latestRoundData), answered by this fake node.
const FEED = { '0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70': 'ETH', '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b': 'USDC' };
const AGG = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const feedAnswer = (usd) => encodeFunctionResult({ abi: AGG, functionName: 'latestRoundData', result: [1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(Math.floor(Date.now() / 1000) - 60), 1n] });
const FEED_USD = { ETH: 1500, USDC: 1 };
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
        if (to.toLowerCase() === QUOTER && data.startsWith(toFunctionSelector(QO[0]))) { const p = decodeFunctionData({ abi: QO, data }).args[0]; return p.fee === 500 ? r(encodeFunctionResult({ abi: QO, functionName: 'quoteExactOutputSingle', result: [p.amount / (4n * 10n ** 8n), 0n, 1, 95000n] })) : { jsonrpc: '2.0', id: c.id, error: { message: 'execution reverted' } }; }
        if (to.toLowerCase() === QUOTER) { const p = decodeFunctionData({ abi: Q, data }).args[0]; return p.fee === 500 ? r(encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [p.amountIn * 4n * 10n ** 8n, 0n, 1, 90000n] })) : { jsonrpc: '2.0', id: c.id, error: { message: 'execution reverted' } }; }
        if (FEED[to.toLowerCase()]) return r(feedAnswer(FEED_USD[FEED[to.toLowerCase()]]));
        if (to.toLowerCase() === USDC) { const d = decodeFunctionData({ abi: ERC20, data }); return r(encodeFunctionResult({ abi: ERC20, functionName: d.functionName, result: d.functionName === 'allowance' ? 0n : 1000n * 10n ** 6n })); }
      }
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected ' + c.method } };
    })));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [], direct = [];
try {
  const ctx = await b.newContext({ viewport: { width: Number(process.env.R0_W || 390), height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  // A fake browser wallet: records what the page asks; starts on Base mainnet to test the switch.
  await ctx.addInitScript((me) => {
    window.__wallet = { calls: [], chain: '0x2105' };
    window.ethereum = { request: async ({ method, params }) => {
      window.__wallet.calls.push({ method, params });
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [me];
      if (method === 'eth_chainId') return window.__wallet.chain;
      if (method === 'wallet_switchEthereumChain') { window.__wallet.chain = params[0].chainId; return null; }
      if (method === 'eth_sendTransaction') return '0x' + String(window.__wallet.calls.length).padStart(64, '0');
      // EIP-5792, only once the test turns it on
      if (method === 'wallet_getCapabilities' && window.__wallet.batch) return { [params[1][0]]: { atomic: { status: 'supported' } } };
      if (method === 'wallet_sendCalls' && window.__wallet.batch) return { id: 'batch-1' };
      if (method === 'wallet_getCallsStatus' && window.__wallet.batch) return { version: '2.0.0', id: params[0], status: 200, atomic: true, receipts: [{ status: '0x1', transactionHash: '0x' + 'b'.repeat(64) }] };
      throw new Error('unsupported ' + method);
    } };
  }, ME);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('request', (q) => { if (q.url().includes(':18545') || q.url().includes('/chain/') || q.url().includes('sepolia.base.org')) direct.push(q.url()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  // Connect the (fake) browser wallet in Account.
  await p.getByRole('button', { name: 'Menu', exact: true }).click();
  await accountPage(p, 'Wallet');
  await (await walletBtn(p, 'Connect browser wallet')).click();
  await p.locator('.wallet-card').getByText(ME).waitFor();
  await p.keyboard.press('Escape');
  // W-trade-easy (5): the per-trade limit is in Settings (default 250 USDC); set it to 50 here.
  await settingsPage(p, 'Limit for one trade'); // APP-look: Settings > Trades > Limit for one trade
  await p.getByText(/Now: 250 USDC \(default\)/).waitFor();
  await p.locator('#trade-cap').fill('50');
  await p.getByRole('button', { name: 'Save', exact: true }).click();
  await p.getByText('Saved: 50 USDC.').waitFor();
  await p.keyboard.press('Escape');

  const box = p.getByRole('textbox', { name: 'Message' });
  await box.fill('buy 100 USDC of PEPE');
  await p.locator('.swap-chip').getByText(/"PEPE" is not on r0's list for Base Sepolia/).waitFor();
  await box.fill('buy 100 USDC of ETH');
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  const sheet = p.getByRole('dialog', { name: 'Swap (test network)' });
  // W-trade-easy (3)(4): the short card first; full numbers only in Details, which starts closed.
  await sheet.locator('.swap-short').waitFor({ timeout: 30000 });
  const short = await sheet.locator('.swap-short').innerText();
  assert.match(short, /100 USDC → about 0\.04 ETH/);
  assert.match(short, /at least 0\.0398 ETH/);
  assert.match(short, /fee (under \$0\.01|about [0-9.]+ \$?|about [0-9.]+ test ETH)/);
  assert.match(short, /Base Sepolia test/);
  await sheet.getByText('Trades are public on Base.').waitFor();
  // (7) the test pool is far from the feed: a visible note, Buy not stopped for it on the test network
  await sheet.getByText(/^Price check: this pool prices 1 ETH at about 2,500 USD, 66\.7% away from 1,500 USD on Chainlink's ETH \/ USD feed\. Test tokens have no value/).waitFor({ timeout: 20000 });
  assert.equal(await sheet.locator('.swap-card').isVisible(), false, 'Details open by default');
  assert.equal(await sheet.getByText(/^Who sees what/).isVisible(), false, 'who-sees-what outside Details');
  await sheet.getByText(/Your wallet asks twice: step 1 of 2 approves exactly/).waitFor();
  const signBtn = sheet.getByRole('button', { name: 'Buy', exact: true });
  // (5) above the limit from Settings: asked once on the card, never hidden in Details
  await sheet.getByText(/This order is about 100\.00 USDC, above your per-trade limit of 50 USDC/).waitFor();
  assert.ok(await signBtn.isDisabled(), 'Buy enabled above the limit');
  await p.screenshot({ path: `${out}/wtrade-easy-card-mobile.png`, fullPage: true, caret: 'initial' });
  await sheet.getByRole('button', { name: 'Allow this order' }).click();
  await sheet.getByText('Allowed for this order only.').waitFor();
  await sheet.locator('.swap-details summary').click();
  const card = await sheet.locator('.swap-card').innerText();
  assert.match(card, /You pay\s+100 USDC/);
  assert.match(card, /You receive \(quoted\)\s+0\.04 ETH/);
  assert.match(card, /Pool fee\s+0\.05%/);
  assert.match(card, /Approve exactly 100 USDC/);
  await sheet.getByText(/Per-trade limit: 50 USDC; change it in Settings/).waitFor();
  await sheet.getByText(/and in a separate request your wallet address/).waitFor();
  await sheet.getByText('Your wallet is on Base; Buy will ask it to switch to Base Sepolia (test network).').waitFor();
  await sheet.locator('button:enabled', { hasText: 'Buy' }).waitFor({ timeout: 10000 });
  await p.screenshot({ path: `${out}/w7-swap-card-mobile.png`, fullPage: true, caret: 'initial' });
  await sheet.locator('.swap-details summary').click();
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
  await p.screenshot({ path: `${out}/w7-swap-done-mobile.png`, fullPage: true, caret: 'initial' });

  await sheet.locator('.swap-details summary').click();
  await sheet.getByRole('button', { name: 'Ask the model to explain' }).click();
  await sheet.waitFor({ state: 'detached' });
  await p.locator('.doc-chip').getByText('swap check').waitFor();
  assert.match(await p.getByRole('textbox', { name: 'Message' }).inputValue(), /^What does this do if I sign it/);
  await p.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
  await p.keyboard.press('Control+Enter');
  await p.locator('.msg.assistant').first().waitFor({ timeout: 60000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  assert.match(await p.locator('.msg.assistant').last().innerText(), /and an attached document/);
  // W-trade-chat: a typed order opens its filled card on Send and never reaches the model; a half order asks only for
  // what is missing; questions never show a chip.
  const watch = async (where) => { const n = await p.locator('.page-watch').count(); if (n) { await p.locator('.page-watch .link').first().click().catch(() => {}); throw new Error(`page watch at ${where}: ${await p.locator('.page-watch').first().innerText()}`); } };
  await watch('start of W-trade-chat');
  const users = () => p.locator('.msg.user').count();
  const box2 = p.getByRole('textbox', { name: 'Message' });
  await box2.fill('should i buy eth?');
  await p.waitForTimeout(600);
  assert.equal(await p.locator('.swap-chip').count(), 0, 'a question showed a trade chip');
  const before = await users();
  // A wallet that runs calls together: approval and swap in one prompt (the card says so before signing).
  await p.evaluate(() => { window.__wallet.batch = true; });
  await box2.fill('100 dolarlik eth al');
  await p.locator('.swap-chip').getByText(/swap of 100 USDC for ETH/).waitFor();
  await box2.press('Control+Enter');
  let s2 = p.getByRole('dialog', { name: 'Swap (test network)' });
  await s2.locator('.swap-short').waitFor({ timeout: 30000 });
  assert.match(await s2.locator('.swap-short').innerText(), /100 USDC → about 0\.04 ETH/);
  await s2.getByText('Dollars are paid in USDC.').waitFor();
  await s2.getByText(/One prompt in your wallet: the exact approval and the trade together/).waitFor();
  await s2.locator('.swap-details summary').click();
  await s2.getByText(/Who sees what: .*not your IP address.*the trade is public on the test network/).waitFor();
  await s2.getByRole('button', { name: 'Allow this order' }).click();
  await s2.locator('button:enabled', { hasText: 'Buy' }).click();
  await s2.locator('.swap-steps li.st-done').nth(1).waitFor({ timeout: 30000 });
  const batch = (await p.evaluate(() => window.__wallet.calls)).filter((c) => c.method === 'wallet_sendCalls');
  assert.equal(batch.length, 1, 'not one bundled prompt');
  const bc = batch[0].params[0];
  assert.equal(bc.atomicRequired, true); assert.equal(bc.chainId, '0x14a34'); assert.equal(bc.from, ME); assert.equal(bc.calls.length, 2);
  assert.equal(decodeFunctionData({ abi: ERC20, data: bc.calls[0].data }).args[1], 100_000_000n, 'bundled approval is not exact');
  assert.equal(bc.calls[1].to.toLowerCase(), ROUTER);
  await p.screenshot({ path: `${out}/wtrade-chat-bundled-mobile.png`, fullPage: true, caret: 'initial' });
  await p.keyboard.press('Escape'); await s2.waitFor({ state: 'detached' });
  assert.equal(await users(), before, 'the typed order went to the model');
  await box2.fill('sell half my usdc');
  const ask = p.locator('.swap-ask');
  await ask.getByText('Sell half of your USDC for which token?').waitFor();
  assert.equal(await ask.getByLabel('Amount you pay').count(), 0, 'asked for an amount the user gave');
  await box2.press('Control+Enter');
  await p.getByText(/Answer it above the message box\. Nothing was sent to the model/).waitFor();
  assert.equal(await users(), before, 'the half order went to the model');
  await watch('ask chip');
  await ask.locator('#sw-receive').click();
  await p.getByRole('option', { name: 'ETH', exact: true }).click();
  await watch('after the select');
  await p.screenshot({ path: `${out}/wtrade-chat-ask-mobile.png`, caret: 'initial' });
  await ask.getByRole('button', { name: 'Get a quote' }).click();
  s2 = p.getByRole('dialog', { name: 'Swap (test network)' });
  await s2.locator('.swap-short').waitFor({ timeout: 30000 });
  assert.match(await s2.locator('.swap-short').innerText(), /500 USDC → about 0\.2 ETH/);
  await s2.getByText(/above your per-trade limit of 50 USDC/).waitFor();
  await s2.locator('.swap-details summary').click();
  assert.match(await s2.locator('.swap-card').innerText(), /You pay\s+500 USDC \(half of your USDC, read from your balance now\)/);
  await p.screenshot({ path: `${out}/wtrade-chat-half-card-mobile.png`, fullPage: true, caret: 'initial' });
  await p.keyboard.press('Escape'); await s2.waitFor({ state: 'detached' });
  // Pasted orders: never a card. (WebKit has no clipboard permissions in Playwright: Chromium only.)
  if (await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).then(() => true, () => false)) {
    await box2.fill('');
    await p.evaluate(() => navigator.clipboard.writeText('swap 5 usdc to eth'));
    await box2.focus(); await p.keyboard.press('Control+V');
    await p.locator('.swap-chip').getByText(/was pasted or transcribed\. Type the swap yourself/).waitFor();
    assert.equal(await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).count(), 0);
  }
  await box2.fill('');
  // W-trade-out: "buy 0.01 eth" is an exact amount bought: the chip asks only which token pays, the card receives
  // exactly 0.01 ETH, pays at most the quote plus slippage, and sets the approval back to 0 in the same bundle.
  await box2.fill('buy 0.01 eth');
  const ask2 = p.locator('.swap-ask');
  await ask2.getByText('Buy 0.01 ETH: pay with which token?').waitFor();
  assert.equal(await ask2.getByLabel('Amount you pay').count(), 0, 'asked for an amount the user gave');
  await ask2.locator('#sw-pay').click();
  await p.getByRole('option', { name: 'USDC', exact: true }).click();
  await ask2.getByRole('button', { name: 'Get a quote' }).click();
  s2 = p.getByRole('dialog', { name: 'Swap (test network)' });
  await s2.locator('.swap-short').waitFor({ timeout: 30000 });
  const short3 = await s2.locator('.swap-short').innerText();
  assert.match(short3, /about 25 USDC → 0\.01 ETH/);
  assert.match(short3, /at most 25\.125 USDC/);
  await s2.locator('.swap-details summary').click();
  const card3 = await s2.locator('.swap-card').innerText();
  assert.match(card3, /You receive\s+exactly 0\.01 ETH \(the amount you typed\)/);
  assert.match(card3, /You pay \(quoted\)\s+25 USDC/);
  assert.match(card3, /At most \(after slippage\)\s+25\.125 USDC/);
  await watch('exact-output card');
  await p.screenshot({ path: `${out}/wtrade-out-card-mobile.png`, fullPage: true, caret: 'initial' });
  await s2.locator('button:enabled', { hasText: 'Buy' }).click();
  await s2.locator('.swap-steps li.st-done').nth(2).waitFor({ timeout: 30000 });
  const batch3 = (await p.evaluate(() => window.__wallet.calls)).filter((c) => c.method === 'wallet_sendCalls');
  assert.equal(batch3.length, 2, 'not one bundled prompt for the exact-output trade');
  const b3 = batch3[1].params[0].calls;
  assert.equal(b3.length, 3);
  assert.equal(decodeFunctionData({ abi: ERC20, data: b3[0].data }).args[1], 25_125_000n, 'approval is not the maximum in');
  assert.equal(decodeFunctionData({ abi: ERC20, data: b3[2].data }).args[1], 0n, 'approval not set back to 0');
  await p.keyboard.press('Escape'); await s2.waitFor({ state: 'detached' });
  assert.equal(await users(), before, 'the exact-output order went to the model');
  await box2.fill('');
  assert.deepEqual([...methods].sort(), ['eth_call', 'eth_gasPrice', 'eth_getBalance', 'eth_getTransactionByHash', 'eth_getTransactionCount', 'eth_getTransactionReceipt']); // NIGHT-2e: the bought ETH balance and the transaction's nonce (replaced or not), reads only; NIGHT-2f: the account's count before the wallet is asked
  assert.deepEqual(direct, [], 'the browser called a node or the chain route directly');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, sends: sends.length }));
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); node.close(); }
