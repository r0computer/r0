// E2E (demo stack), W-wallet-create: a trade with a wallet made inside r0, at iPhone width, with no passkey support
// on r0's own page (the passkey lives in Coinbase Wallet's window). The draft "buy 100 USDC of ETH" opens the card
// without a wallet; "Create wallet" opens Coinbase Wallet's window (here a stand-in, _mockwallet.mjs, served at
// keys.coinbase.com so no test reaches Coinbase); the same card goes on with the same order; with no test USDC the
// button is "Get test USDC" (W-trade-easy 6); "Buy"
// opens the window again from the tap and sends exactly the approval and the swap, on Base Sepolia, all or nothing.
// Also: declining in the window, a blocked window, and a second device that signs in to the same wallet.
//   R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// Usage: node tests/browser/basetrade.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionResult, parseAbi, toFunctionSelector } from 'viem';
import { acctItem, accountPage } from './_acct.mjs';
import { WALLET_HTML } from './_mockwallet.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-basetrade';
fs.mkdirSync(out, { recursive: true });
const ME = '0x00000000000000000000000000000000000bA5e1';
const QUOTER = '0xc5290058841028f1614f3a6f0f5816cad0df5e27', ROUTER = '0x94cc0aac535ccdb3c01d6787d6413c739ae12bc4', USDC = '0x036cbd53842c5426634e7929541ec2318f3dcf7e';
const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
// The fake Base Sepolia node: 1000 test USDC until the stand-in wallet runs the bundle, then 900 (0 while `empty`).
let spent = false, empty = false;
const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(JSON.parse(b).map((c) => {
      const r = (result) => ({ jsonrpc: '2.0', id: c.id, result });
      if (c.method === 'eth_gasPrice') return r('0xf4240');
      if (c.method === 'eth_getBalance') return r('0x0');
      if (c.method === 'eth_call') {
        const { to, data } = c.params[0];
        if (to.toLowerCase() === QUOTER && data.startsWith(toFunctionSelector(Q[0]))) { const p = decodeFunctionData({ abi: Q, data }).args[0]; return p.fee === 500 ? r(encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [p.amountIn * 4n * 10n ** 8n, 0n, 1, 90000n] })) : { jsonrpc: '2.0', id: c.id, error: { message: 'execution reverted' } }; }
        if (to.toLowerCase() === USDC) { const d = decodeFunctionData({ abi: ERC20, data }); return r(encodeFunctionResult({ abi: ERC20, functionName: d.functionName, result: d.functionName === 'allowance' ? 0n : (empty ? 0n : spent ? 900n : 1000n) * 10n ** 6n })); }
      }
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected ' + c.method } };
    })));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [];
const log = [];
let mode = 'approve';
async function device() {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  // A browser without passkeys: r0's page itself needs none for this wallet.
  await ctx.addInitScript(() => { delete window.PublicKeyCredential; });
  await ctx.route('https://keys.coinbase.com/**', (route) => route.fulfill({ contentType: 'text/html', body: WALLET_HTML(ME, mode) }));
  await ctx.exposeFunction('walletLog', (x) => { log.push(JSON.parse(x)); });
  await ctx.exposeFunction('walletSign', (a) => { const action = JSON.parse(a); if (action.method === 'wallet_sendCalls') { spent = true; return { id: 'bundle-1' }; } return '0x'; });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return { ctx, p };
}
const windows = (ctx) => ctx.pages().length - 1;
try {
  const { ctx, p } = await device();
  const box = p.getByRole('textbox', { name: 'Message' });
  await box.fill('buy 100 USDC of ETH');
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  const sheet = p.getByRole('dialog', { name: 'Swap (test network)' });
  await sheet.locator('.swap-short').waitFor({ timeout: 30000 }).catch(() => {});
  // 1. no wallet: "Create wallet" first, "I already have a wallet" second, the two plain lines, no "soon"
  const text = await sheet.innerText();
  assert.doesNotMatch(text, /\bsoon\b/i);
  assert.match(text, /To trade, you need a wallet/);
  // K1-wen (2): two short lines; the rest, with what happens when the passkey is lost, under "How this works"
  assert.match(text, /(Face ID|A passkey) opens a Base Account\.\nCoinbase runs it, r0 never has the key\./);
  assert.doesNotMatch(text, /->/);
  const how = sheet.locator('details.wallet-how');
  assert.equal(await how.getAttribute('open'), null);
  assert.ok(!(await sheet.getByText(/If you lose the passkey and its sync/).isVisible()));
  await how.locator('summary').click();
  await sheet.getByText(/If you lose the passkey and its sync, you lose access to this wallet and what is in it\. r0 cannot restore it, because r0 never has the key/).waitFor();
  await sheet.getByText(/On a new phone you get back in with the same passkey, synced by your iCloud or Google account\./).waitFor();
  await sheet.getByText(/Coinbase sees this wallet, and its window sees your IP address\./).waitFor();
  { const b = await how.boundingBox(); const vw = p.viewportSize().width; assert.ok(b && b.x >= 0 && b.x + b.width <= vw + 1, `How this works fits ${vw} px`); }
  await sheet.screenshot({ path: `${out}/k1wen-card-how-390.png`, caret: 'initial' });
  await how.locator('summary').click();
  await sheet.getByRole('button', { name: 'I already have a wallet' }).waitFor();
  // W-trade-wallets: on a touch device with no wallet in the page, the documented MetaMask link (bare host, no order)
  if (await p.evaluate(() => matchMedia('(pointer: coarse)').matches)) {
    assert.equal(await sheet.getByRole('link', { name: 'Open in the MetaMask app' }).getAttribute('href'), 'https://link.metamask.io/dapp/app.r0.computer');
    await sheet.getByText(/type the order again there/).waitFor();
  }
  await p.screenshot({ path: `${out}/basetrade-nowallet-390.png`, fullPage: true, caret: 'initial' });
  // 2. cancel in the middle: the user declines in the window; nothing is kept
  mode = 'decline';
  await sheet.getByRole('button', { name: 'Create wallet' }).click();
  await sheet.getByText(/You declined the request in Coinbase Wallet/).waitFor({ timeout: 15000 });
  await sheet.getByRole('button', { name: 'Create wallet' }).waitFor();
  // 3. create: the window opens from the tap; the same card goes on with the same order
  mode = 'approve'; empty = true;
  await sheet.getByRole('button', { name: 'Create wallet' }).click();
  await sheet.getByText(/Wallet ready: 0x0000…A5e1\. Your order is unchanged\./).waitFor({ timeout: 15000 }).catch(async (e) => { console.log('SHEET:', await sheet.innerText()); console.log('LOG:', JSON.stringify(log).slice(0, 300), 'pages', ctx.pages().length, 'ERRORS', JSON.stringify(errors)); throw e; });
  assert.equal(windows(ctx), 0, 'the wallet window stayed open');
  // W-trade-easy (6): no test USDC yet: the button is "Get test USDC" (Circle's faucet), never a Buy that cannot work
  const get = sheet.getByRole('link', { name: 'Get test USDC' });
  await get.waitFor({ timeout: 15000 });
  assert.equal(await get.getAttribute('href'), 'https://faucet.circle.com/');
  assert.equal(await sheet.getByRole('button', { name: 'Buy', exact: true }).count(), 0, 'Buy shown with no USDC');
  await sheet.getByText(/Your wallet has 0 USDC, not enough for this order\./).waitFor();
  await p.screenshot({ path: `${out}/basetrade-nofunds-390.png`, fullPage: true, caret: 'initial' });
  empty = false;
  await sheet.getByRole('button', { name: 'New quote' }).click();
  assert.match(await sheet.locator('.swap-short').innerText(), /100 USDC → about 0\.04 ETH/);
  const sign = sheet.getByRole('button', { name: 'Buy', exact: true });
  await sheet.locator('button:enabled', { hasText: 'Buy' }).waitFor({ timeout: 15000 });
  await sheet.getByText(/You confirm it once in the Coinbase Wallet window with your passkey \(the exact approval and the trade together\)/).waitFor();
  assert.equal(spent, false, 'something was sent before the user signed');
  await p.screenshot({ path: `${out}/basetrade-card-390.png`, fullPage: true, caret: 'initial' });
  // 4. a blocked window: plain words, nothing sent, the card stays
  await p.evaluate(() => { window.__open = window.open; window.open = () => null; });
  await sign.click();
  await sheet.getByText(/Your browser blocked the Coinbase Wallet window/).waitFor();
  await p.evaluate(() => { window.open = window.__open; });
  assert.equal(spent, false);
  // 5. sign: exactly the approval and the swap, on Base Sepolia, all or nothing, no capabilities
  await sign.click();
  await sheet.locator('.swap-steps li.st-done').waitFor({ timeout: 30000 });
  const sent = log.filter((x) => x.action?.method === 'wallet_sendCalls');
  assert.equal(sent.length, 1, 'not one bundle');
  const [prm] = sent[0].action.params;
  assert.deepEqual(Object.keys(prm).sort(), ['atomicRequired', 'calls', 'chainId', 'from', 'version']);
  assert.equal(prm.chainId, '0x14a34'); assert.equal(prm.atomicRequired, true); assert.equal(prm.from, ME); assert.equal(sent[0].chainId, 84532);
  assert.equal(prm.calls.length, 2);
  assert.equal(prm.calls[0].to.toLowerCase(), USDC);
  const ap = decodeFunctionData({ abi: ERC20, data: prm.calls[0].data });
  assert.equal(ap.functionName, 'approve'); assert.equal(ap.args[0].toLowerCase(), ROUTER); assert.equal(ap.args[1], 100_000_000n, 'approval is not exact');
  assert.equal(prm.calls[1].to.toLowerCase(), ROUTER);
  await sheet.locator('.swap-steps').getByText('Confirmed on the network.').waitFor();
  await sheet.locator('.swap-details summary').click();
  assert.match(await sheet.innerText(), /Coinbase sees the trade, and its window sees your IP address/);
  await p.screenshot({ path: `${out}/basetrade-done-390.png`, fullPage: true, caret: 'initial' });
  await p.keyboard.press('Escape');
  // 6. Account: address, copy, Add funds with the test USDC faucet, the two lines; the wallet is not in plain storage
  await p.getByRole('button', { name: 'Menu', exact: true }).click();
  await accountPage(p, 'Wallet');
  const card = p.locator('.wallet-card');
  await card.getByText(ME).waitFor();
  await card.getByRole('button', { name: 'Copy wallet address' }).waitFor();
  // APP-look screens2: Add funds and the two lines are one tap deeper (Wallet > Add funds)
  await p.getByRole('dialog').last().locator('.srow').filter({ hasText: /^\s*Add funds/ }).click();
  const funds = p.locator('.add-funds');
  await funds.getByText(ME).waitFor();
  assert.equal(await funds.locator('a', { hasText: "Circle's test faucet" }).getAttribute('href'), 'https://faucet.circle.com/');
  assert.match(await funds.innerText(), /(Face ID|A passkey) opens a Base Account\.\nCoinbase runs it, r0 never has the key\./); // K1-wen
  await funds.locator('details.wallet-how summary').click();
  await funds.getByText(/r0 cannot restore it, because r0 never has the key/).waitFor();
  assert.equal(await p.evaluate((a) => JSON.stringify({ ...localStorage, ...sessionStorage }).toLowerCase().includes(a), ME.toLowerCase()), false);
  await p.screenshot({ path: `${out}/basetrade-account-390.png`, fullPage: true, caret: 'initial' });
  // 7. a second device: Account > Create wallet signs in to the same Base Account
  const two = await device();
  await two.p.getByRole('button', { name: 'Menu', exact: true }).click();
  await accountPage(two.p, 'Wallet');
  await two.p.getByRole('button', { name: 'Create wallet', exact: true }).click();
  await two.p.locator('.wallet-card').getByText(ME).waitFor({ timeout: 15000 });
  assert.deepEqual(errors, []);
  console.log('basetrade: ok');
} finally { await b.close(); node.close(); }
