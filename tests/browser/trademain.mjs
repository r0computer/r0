// E2E (demo stack): W-trade card on Base MAINNET, only when the gateway offers it (R0_TRADE_MAINNET=1; off in
// production until the owner writes "TRADE GO"). Fake Base node and fake browser wallet: nothing reaches a real chain.
// Checks: the chip and sheet say "real funds"; price impact and the fixed token addresses are on the card; the whole
// plan is simulated before signing; a delegated (EIP-7702) account must be confirmed by the user; a trade that moves
// the price more than 3% or fails in simulation cannot be signed; the swap carries the builder code the card names.
//   R0_TRADE_MAINNET=1 R0_RPC_BASE=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// Usage: node tests/browser/trademain.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionResult, parseAbi, toEventSelector } from 'viem';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-trademain';
fs.mkdirSync(out, { recursive: true });
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const QUOTER = '0x3d4e44eb1374240ce5f1b871ab261cd16335b76a', ROUTER = '0x2626664c2603336e57b271c5c0b26f421741e481', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const DELEGATE = '0x' + 'dd'.repeat(20);
const Q = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256 gasEstimate)']);
const ERC20 = parseAbi(['function approve(address,uint256)', 'function allowance(address,address) view returns (uint256)', 'function balanceOf(address) view returns (uint256)']);
const TRANSFER = toEventSelector('Transfer(address,address,uint256)');
const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
// W-trade-easy (7): Chainlink feeds on Base (latestRoundData), answered by this fake node.
const FEED = { '0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70': 'ETH', '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b': 'USDC' };
const AGG = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const feedAnswer = (usd) => encodeFunctionResult({ abi: AGG, functionName: 'latestRoundData', result: [1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(Math.floor(Date.now() / 1000) - 60), 1n] });
const FEED_USD = { ETH: 2480, USDC: 1 };
const methods = new Set(); let sims = 0;
// 1 USDC buys 0.0004 ETH; above 500 USDC the pool gives 10% less (price impact); 7 USDC fails in simulation.
let drop = false; // set through /drop: the pool then gives 5% less (the price moved after the card was shown)
const rate0 = (amt) => (amt > 500_000_000n ? (amt * 4n * 10n ** 8n * 9n) / 10n : amt * 4n * 10n ** 8n);
const rate = (amt) => (drop ? (rate0(amt) * 95n) / 100n : rate0(amt));
const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/drop') { drop = true; FEED_USD.ETH = 2600; res.end('{}'); return; } // the wallet's node is told in the page // the market moved too (pool now about 2,632)
    if (req.url === '/feedfar') { FEED_USD.ETH = 2000; res.end('{}'); return; }
    if (req.url === '/feednear') { FEED_USD.ETH = 2480; res.end('{}'); return; }
    const calls = JSON.parse(b);
    res.end(JSON.stringify(calls.map((c) => {
      methods.add(c.method);
      const r = (result) => ({ jsonrpc: '2.0', id: c.id, result });
      if (c.method === 'eth_gasPrice') return r('0xf4240');
      if (c.method === 'eth_getCode') return r(c.params[0].toLowerCase() === ME.toLowerCase() ? '0xef0100' + DELEGATE.slice(2) : '0x');
      if (c.method === 'eth_getTransactionReceipt') return r({ status: '0x1', transactionHash: c.params[0] });
      if (c.method === 'eth_simulateV1') {
        sims++;
        const cs = c.params[0].blockStateCalls[0].calls;
        const swap = decodeFunctionData({ abi: parseAbi(['function multicall(uint256,bytes[])']), data: cs.at(-1).data.slice(0, cs.at(-1).data.length - 0) }).args[1][0];
        const amt = BigInt('0x' + swap.slice(10 + 64 * 4, 10 + 64 * 5));
        if (amt === 7_000_000n) return r([{ calls: cs.map((_, i) => (i === cs.length - 1 ? { status: '0x0', error: { message: 'execution reverted: Too little received' }, logs: [] } : { status: '0x1', logs: [] })) }]);
        return r([{ calls: cs.map((_, i) => ({ status: '0x1', logs: i === cs.length - 1 ? [{ address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', topics: [TRANSFER, pad(ROUTER), pad(ME)], data: '0x' + rate(amt).toString(16) }] : [] })) }]);
      }
      if (c.method === 'eth_call') {
        const { to, data } = c.params[0];
        if (to.toLowerCase() === QUOTER) { const p = decodeFunctionData({ abi: Q, data }).args[0]; return p.fee === 500 ? r(encodeFunctionResult({ abi: Q, functionName: 'quoteExactInputSingle', result: [rate(p.amountIn), 0n, 1, 90000n] })) : { jsonrpc: '2.0', id: c.id, error: { message: 'execution reverted' } }; }
        if (FEED[to.toLowerCase()]) return r(feedAnswer(FEED_USD[FEED[to.toLowerCase()]]));
        if (to.toLowerCase() === USDC) { const d = decodeFunctionData({ abi: ERC20, data }); return r(encodeFunctionResult({ abi: ERC20, functionName: d.functionName, result: d.functionName === 'allowance' ? 0n : 5000n * 10n ** 6n })); }
      }
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected ' + c.method } };
    })));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [], direct = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.addInitScript((me) => {
    window.__wallet = { calls: [], chain: '0x14a34', usd: { ETH: 2480, USDC: 1 } }; // starts on Base Sepolia: must be asked to switch to Base
    // SEC-swapsrc: the wallet's own node answers Chainlink's feeds (latestRoundData), separately from r0's relay
    const FEEDS = { '0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70': 'ETH', '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b': 'USDC' };
    const w = (n) => BigInt(n).toString(16).padStart(64, '0');
    window.ethereum = { request: async ({ method, params }) => {
      window.__wallet.calls.push({ method, params });
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [me];
      if (method === 'eth_chainId') return window.__wallet.chain;
      if (method === 'wallet_switchEthereumChain') { window.__wallet.chain = params[0].chainId; return null; }
      if (method === 'eth_call' && FEEDS[String(params[0].to).toLowerCase()]) { if (window.__wallet.chain !== '0x2105') throw new Error('wrong chain'); return '0x' + w(1) + w(Math.round(window.__wallet.usd[FEEDS[params[0].to.toLowerCase()]] * 1e8)) + w(0) + w(Math.floor(Date.now() / 1000) - 60) + w(1); }
      if (method === 'eth_sendTransaction') return '0x' + String(window.__wallet.calls.length).padStart(64, '0');
      throw new Error('unsupported ' + method);
    } };
  }, ME);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('request', (q) => { if (q.url().includes(':18545') || q.url().includes('/chain/') || q.url().includes('mainnet.base.org')) direct.push(q.url()); });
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
  // A pasted swap (a copied answer or page) is never offered on mainnet: it must be typed.
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await p.evaluate(() => navigator.clipboard.writeText('swap 5 USDC to AERO'));
  await box.focus(); await p.keyboard.press('Control+V');
  await p.locator('.swap-chip').getByText(/was pasted or transcribed\. On Base, type the swap yourself/).waitFor();
  assert.equal(await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).count(), 0);
  await box.fill(''); // emptied: typed text is read again
  await box.fill('buy 100 USDC of PEPE');
  await p.locator('.swap-chip').getByText(/"PEPE" is not on r0's list for Base \(ETH, USDC, cbBTC, cbETH and AERO\)/).waitFor();

  // Price impact above 3%: blocked.
  await box.fill('buy 1000 USDC of ETH');
  await p.locator('.swap-chip').getByText(/on Base\. Real funds/).waitFor();
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  let sheet = p.getByRole('dialog', { name: 'Swap on Base' });
  await sheet.locator('.swap-short').waitFor({ timeout: 30000 });
  await sheet.getByText(/move the pool's price by about 10\.0%/).waitFor();
  await sheet.getByText(/This order is about 1000\.00 USDC, above your per-trade limit of 250 USDC/).waitFor(); // default limit
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });

  // Fails in simulation: blocked.
  await box.fill('buy 7 USDC of ETH');
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  sheet = p.getByRole('dialog', { name: 'Swap on Base' });
  await sheet.getByText(/The simulation says this trade would not work: step 2 .*Too little received/).waitFor({ timeout: 30000 });
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });

  // (7) the pool is far from the second price source: Buy is stopped on Base, with the reason on the card
  await fetch('http://127.0.0.1:18545/feedfar');
  await box.fill('buy 20 USDC of ETH');
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  sheet = p.getByRole('dialog', { name: 'Swap on Base' });
  await sheet.getByText(/^Price check: this pool prices 1 ETH at about 2,500 USD, 25\.0% away from 2,000 USD on Chainlink's ETH \/ USD feed\. The trade is stopped/).waitFor({ timeout: 30000 });
  assert.ok(await sheet.getByRole('button', { name: 'Buy', exact: true }).isDisabled(), 'Buy enabled with the price far from the feed');
  await p.screenshot({ path: `${out}/trade-pricegap-mobile.png`, fullPage: true, caret: 'initial' });
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  await fetch('http://127.0.0.1:18545/feednear');

  await box.fill('buy 100 USDC of ETH');
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  sheet = p.getByRole('dialog', { name: 'Swap on Base' });
  await sheet.locator('.swap-short').waitFor({ timeout: 30000 });
  assert.match(await sheet.locator('.swap-short').innerText(), /100 USDC → about 0\.04 ETH[\s\S]*at least 0\.0398 ETH[\s\S]*Base/);
  await sheet.locator('.swap-details summary').click();
  const card = await sheet.locator('.swap-card').innerText();
  assert.match(card, /You receive \(quoted\)\s+0\.04 ETH/);
  assert.match(card, /Price impact\s+about 0\.00%/);
  assert.match(card, new RegExp(`Tokens\\s+USDC ${USDC}, ETH \\(native ETH\\): both on r0's fixed list`, 'i'));
  assert.match(card, /Network\s+Base$/m);
  assert.match(await sheet.innerText(), /Base mainnet: real funds/);
  await sheet.getByText(/Simulated on the latest Base state: it works/).waitFor({ timeout: 30000 });
  const signBtn = sheet.getByRole('button', { name: 'Buy', exact: true });
  await sheet.getByText(/Your account has delegated its code to 0xdddd/).waitFor();
  assert.ok(await signBtn.isDisabled(), 'sign enabled for a delegated account without confirmation');
  await sheet.getByLabel(/is my own setup/).check();
  await sheet.locator('button:enabled', { hasText: 'Buy' }).waitFor({ timeout: 10000 });
  // SEC-swapsrc S6: the builder code tags the user's own transaction, so it is off until the user ticks it
  assert.ok(!(await sheet.getByLabel(/Mark this trade as made through r0/).isChecked()), 'builder code on by default');
  await sheet.getByLabel(/Mark this trade as made through r0/).check();
  await sheet.locator('button:enabled', { hasText: 'Buy' }).waitFor({ timeout: 30000 });
  await p.screenshot({ path: `${out}/trade-card-mobile.png`, fullPage: true, caret: 'initial' });
  assert.equal(await p.evaluate(() => window.__wallet.calls.filter((c) => c.method === 'eth_sendTransaction').length), 0);
  // SEC-swapsrc S1: r0's relay and the wallet's own node disagree on ETH's price: signing stops before the wallet is asked
  await p.evaluate(() => { window.__wallet.usd.ETH = 3100; });
  await signBtn.click();
  await sheet.getByText(/Second check through your wallet: r0's relay says 1 ETH is about 2480\.0 USD, your wallet's connection says 3100\.0 USD .*The trade is stopped and nothing was sent/).waitFor({ timeout: 30000 });
  assert.equal(await p.evaluate(() => window.__wallet.calls.filter((c) => c.method === 'eth_sendTransaction').length), 0, 'sent although the wallet disagreed');
  assert.ok(await p.evaluate(() => window.__wallet.calls.some((c) => c.method === 'eth_call')), 'the wallet was not asked');
  await p.screenshot({ path: `${out}/trade-secondcheck-mobile.png`, fullPage: true, caret: 'initial' });
  await p.evaluate(() => { window.__wallet.usd.ETH = 2480; });
  await sheet.locator('button:enabled', { hasText: 'Buy' }).waitFor({ timeout: 30000 });
  // The price moves after the card was shown: signing stops, nothing is sent, the card shows the new numbers.
  await fetch('http://127.0.0.1:18545/drop');
  await p.evaluate(() => { window.__wallet.usd.ETH = 2600; });
  await signBtn.click();
  await sheet.getByText(/The price moved since this card was shown: you would now get at least 0\.0378\d* ETH instead of 0\.0398 ETH\. Nothing was sent/).waitFor({ timeout: 30000 });
  assert.equal(await p.evaluate(() => window.__wallet.calls.filter((c) => c.method === 'eth_sendTransaction').length), 0, 'sent after the price moved');
  assert.match(await sheet.locator('.swap-card').innerText(), /You receive \(quoted\)\s+0\.038 ETH/);
  await sheet.locator('button:enabled', { hasText: 'Buy' }).waitFor({ timeout: 30000 });
  const simsBefore = sims;
  await signBtn.click();
  await sheet.locator('.swap-steps li.st-done').nth(1).waitFor({ timeout: 30000 });
  assert.ok(sims > simsBefore, 'the fresh plan was not simulated before signing');
  const calls = await p.evaluate(() => window.__wallet.calls);
  const sends = calls.filter((c) => c.method === 'eth_sendTransaction').map((c) => c.params[0]);
  assert.ok(calls.some((c) => c.method === 'wallet_switchEthereumChain' && c.params[0].chainId === '0x2105'), 'no switch to Base');
  assert.equal(sends.length, 2);
  assert.ok(sends.every((s) => s.from === ME && s.chainId === '0x2105'));
  const ap = decodeFunctionData({ abi: ERC20, data: sends[0].data });
  assert.equal(ap.args[0].toLowerCase(), ROUTER); assert.equal(ap.args[1], 100_000_000n);
  assert.equal(sends[1].to.toLowerCase(), ROUTER);
  assert.ok(sends[1].data.endsWith('80218021802180218021'), 'the swap lacks the builder code the card names');
  assert.ok(!sends[0].data.endsWith('80218021802180218021'), 'the approval carries the builder code');
  assert.ok((await sheet.locator('.swap-steps a').first().getAttribute('href')).startsWith('https://basescan.org/tx/'));
  await p.screenshot({ path: `${out}/trade-done-mobile.png`, fullPage: true, caret: 'initial' });
  assert.ok(methods.has('eth_simulateV1') && methods.has('eth_getCode'));
  assert.deepEqual(direct, [], 'the browser called a node directly');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, sims }));
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
  if (process.env.DBG) { const pg = b.contexts()[0]?.pages()[0]; if (pg) console.log((await pg.locator(".swap-sheet").innerText().catch(() => "")).slice(-900)); }
} finally { await b.close(); node.close(); }
