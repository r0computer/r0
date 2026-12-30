// E2E (demo stack), NIGHT-2: the test-network swap with a browser wallet that misbehaves, on a 390 px phone. Every
// stop must say what was sent and what to do next, and the Buy button must come back:
//   switch to Base Sepolia refused, a wallet that never answers, an account switched between the approval and the trade,
//   a declined first step, a wallet that does not know Base Sepolia (asked to add it), a slow transaction prompt,
//   NIGHT-2aa: a wallet that closes with null / '0x' instead of a hash, or with no id for a batch.
//   NIGHT-2ac: a wallet that refuses with the node's reason (no ETH for the fee, a trade that would revert).
//   NIGHT-2af: approval + trade in one prompt that the wallet reports as not sent (400) or reverted (500).
//   NIGHT-51b: a network switch the user answers in the wallet app after longer than r0's wait, while r0 is hidden.
//   R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545 R0_RPC_BASE=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// Usage: node tests/browser/walletfaults.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionResult, parseAbi, toFunctionSelector } from 'viem';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-walletfaults';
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

const OTHER = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const b = await chromium.launch();
const errors = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  // A fake wallet whose faults the test sets in window.__wallet.f before each tap.
  await ctx.addInitScript(([me, other]) => {
    globalThis.__r0WalletWaitMs = 3000;
    // NIGHT-51b: the page's visibility as a phone reports it while the user is in the wallet app
    let vis = 'visible';
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => vis });
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => vis === 'hidden' });
    window.__setVis = (v) => { vis = v; document.dispatchEvent(new Event('visibilitychange')); };
    const W = window.__wallet = { calls: [], chain: '0x2105', acct: me, f: {} };
    const code = (c, m) => Object.assign(new Error(m), { code: c });
    window.ethereum = { request: async ({ method, params }) => {
      W.calls.push({ method, params });
      const f = W.f;
      if (f.silent === method) return new Promise(() => {});
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [W.acct];
      if (method === 'eth_chainId') return W.chain;
      if (method === 'wallet_switchEthereumChain') {
        if (f.refuseSwitch) throw code(4001, 'User rejected the request.');
        if (f.unknown && !W.added) throw code(4902, 'Unrecognized chain ID');
        if (f.away) return new Promise((ok) => { W.release = () => { W.chain = params[0].chainId; ok(null); }; });
        W.chain = params[0].chainId; return null;
      }
      if (method === 'wallet_addEthereumChain') { W.added = params[0]; return null; }
      if (method === 'wallet_getCapabilities' && (f.batchNoId || f.batchStatus)) return { [params[1][0]]: { atomic: { status: 'supported' } } };
      if (method === 'wallet_sendCalls' && f.batchNoId) return null;
      // NIGHT-2af: a batch whose status answers come from the test in turn (the last one repeats)
      if (method === 'wallet_sendCalls' && f.batchStatus) { W.statusAt = 0; return { id: 'batch-' + W.calls.length }; }
      if (method === 'wallet_getCallsStatus' && f.batchStatus) return { version: '2.0.0', id: params[0], ...f.batchStatus[Math.min(W.statusAt++, f.batchStatus.length - 1)] };
      if (method === 'eth_sendTransaction') {
        const n = W.calls.filter((c) => c.method === 'eth_sendTransaction').length;
        if (f.declineAt === n) throw code(4001, 'User denied transaction signature.');
        if (f.failAt === n) throw Object.assign(code(-32603, 'Internal JSON-RPC error.'), { data: { code: -32000, message: f.failText } });
        if (f.slow) await new Promise((ok) => setTimeout(ok, f.slow));
        if (f.switchAfter === n) setTimeout(() => { W.acct = other; }, 0);
        if (f.noHashAt === n) return f.noHash;
        return '0x' + String(W.calls.length).padStart(64, '0');
      }
      throw code(4200, 'unsupported ' + method);
    } };
  }, [ME, OTHER]);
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
  const sends = () => p.evaluate(() => window.__wallet.calls.filter((c) => c.method === 'eth_sendTransaction').length);
  const set = (f, extra = {}) => p.evaluate(([f, x]) => { window.__wallet.f = f; Object.assign(window.__wallet, x); }, [f, extra]);
  const tap = async () => { await buy.and(p.locator(':enabled')).waitFor({ timeout: 20000 }); await buy.click(); };
  const alert = async (re, label) => {
    const a = sheet.locator('.error[role=alert]').filter({ hasText: re });
    await a.waitFor({ timeout: 20000 }).catch(async (e) => { console.log(label, 'page says:', await sheet.locator('.error').allInnerTexts()); throw e; });
    await p.screenshot({ path: `${out}/walletfault-${label}.png`, fullPage: true, caret: 'initial' });
    console.log(label + ':', await a.innerText());
  };
  const open = async () => {
    await box.fill('buy 100 USDC of ETH');
    await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
    await sheet.locator('.swap-short').waitFor({ timeout: 30000 });
  };
  await open();

  // 1. the wallet refuses to switch from Base to Base Sepolia
  await set({ refuseSwitch: true });
  await tap();
  await alert(/^The wallet stayed on Base\. Nothing was sent\. Tap again and accept the switch to Base Sepolia/, '1-switch-refused');
  assert.equal(await sends(), 0);
  await sheet.getByText('Your wallet is on Base; Buy will ask it to switch to Base Sepolia (test network).').waitFor();

  // 2. a wallet that never answers (locked, in the background): the wait ends, the button comes back
  await set({ silent: 'eth_requestAccounts' });
  const t0 = Date.now();
  await tap();
  await alert(/^The wallet has not answered for 3 seconds\. Open the wallet app .* Nothing was signed or sent\.$/, '2-no-answer');
  assert.ok(Date.now() - t0 < 15000, 'waited too long');
  await buy.and(p.locator(':enabled')).waitFor({ timeout: 5000 });
  assert.equal(await sends(), 0);

  // 3. the account changes after the approval: the trade is not asked for
  await set({ switchAfter: 1 });
  await tap();
  await alert(/^The wallet switched to account 0x3C44…93BC during this\. Step 2 of 2 and after were not sent; the steps marked done above were\. Switch back to 0x7099…79C8 in the wallet, then tap again\.$/, '3-account-switched');
  assert.equal(await sends(), 1);
  assert.equal(await sheet.locator('.swap-steps li.st-done').count(), 1);

  // 3b. tapping again on the other account stops before anything (the Account wallet is the one that pays)
  await tap();
  await alert(/^This browser's wallet is on 0x3C44…93BC, not 0x7099…79C8, the wallet connected in Account\. Nothing was sent\./, '3b-other-account');
  assert.equal(await sends(), 1);

  // 4. back on the right account, the user declines the first step
  await set({ declineAt: 2 }, { acct: ME });
  await tap();
  await alert(/^You declined in the wallet\. Nothing was sent\.$/, '4-declined');
  assert.equal(await sends(), 2);

  // 5. declines the second step: says the approval went out and the trade did not
  await set({ declineAt: 4 });
  await tap();
  await alert(/^You declined in the wallet\. Step 2 of 2 and after were not sent; the steps marked done above were\./, '5-declined-step2');
  assert.equal(await sends(), 4);

  // 5b. NIGHT-2aa: the wallet closes the first step with null instead of a hash: said at once, not 15 minutes of
  // "Waiting for the network" with a link to /tx/null; the trade is not asked for
  const NOHASH = /^The wallet closed without giving a transaction hash, so r0 cannot follow it\. If you did not confirm, nothing was sent; if you did, check the wallet's activity list before you try again\./;
  await set({ noHashAt: 5, noHash: null });
  await tap();
  await alert(new RegExp(NOHASH.source + ' Step 2 of 2 was not sent\\.$'), '5b-null-hash');
  assert.equal(await sends(), 5);
  await sheet.locator('.swap-steps').getByText('No transaction hash from the wallet.').waitFor();
  assert.equal(await sheet.locator('a[href*="/tx/null"], a[href$="/tx/"], a[href*="/tx/undefined"]').count(), 0);
  // 5c. the trade step answered with '0x': the approval stays done, the trade is marked, nothing is watched
  await set({ noHashAt: 7, noHash: '0x' });
  await tap();
  await alert(new RegExp(NOHASH.source + '$'), '5c-0x-hash');
  assert.equal(await sends(), 7);
  assert.equal(await sheet.locator('.swap-steps li.st-done').count(), 1);
  // 5d. a wallet that runs both steps together but gives no id back
  await set({ batchNoId: true });
  await tap();
  await alert(/^The wallet closed without giving an id for the transactions, so r0 cannot follow it\./, '5d-batch-no-id');
  assert.equal(await sends(), 7);
  await buy.and(p.locator(':enabled')).waitFor({ timeout: 5000 });
  // 5e. NIGHT-2ac: the wallet refuses the first step with the node's reason nested in -32603 (MetaMask's shape): not
  // "Try again, or close and reopen the wallet" (it fails again the same way) and not the raw text
  await set({ failAt: 8, failText: 'insufficient funds for gas * price + value: address 0x7099 have 0 want 4200000000' });
  await tap();
  await alert(/^This account does not have enough ETH on Base Sepolia \(test network\) for this and its network fee\. Nothing was sent\. Add a little ETH to the account on Base Sepolia \(test network\), then try again\.$/, '5e-no-eth');
  assert.equal(await sends(), 8);
  // 5f. the trade step would revert: says the approval went out, the trade did not, and that the same will fail again
  await set({ failAt: 10, failText: 'execution reverted: Too little received' });
  await tap();
  await alert(/^The wallet's check says this transaction would fail on Base Sepolia \(test network\), so it was not sent\. Step 2 of 2 and after were not sent; the steps marked done above were\. The same again will fail too/, '5f-revert');
  assert.equal(await sends(), 10);
  assert.equal(await sheet.locator('.error[role=alert]').filter({ hasText: /Too little|JSON-RPC|0x7099/ }).count(), 0);
  await buy.and(p.locator(':enabled')).waitFor({ timeout: 5000 });
  // 5g. NIGHT-2af: approval and trade in one prompt, the wallet reports pending, then 400 (it will not put them
  // onchain): before, the steps said 'Reverted onchain' and no message said that nothing was paid
  await set({ batchStatus: [{ status: 100 }, { status: 100 }, { status: 400 }] });
  await tap();
  await alert(/^Your wallet did not send the approval and the trade: nothing was swapped and no fee was paid\. Tap Buy for a fresh quote if you still want it\.$/, '5g-batch-not-sent');
  assert.equal(await sheet.locator('.swap-steps').getByText(/Reverted onchain/).count(), 0);
  await buy.and(p.locator(':enabled')).waitFor({ timeout: 5000 });
  // 5h. the batch reverted onchain (500): the fee was paid, nothing was swapped
  await set({ batchStatus: [{ status: 500, atomic: true, receipts: [{ status: '0x0', transactionHash: '0x' + 'c'.repeat(64) }] }] });
  await tap();
  await alert(/^The approval and the trade reverted onchain together: nothing was swapped \(the network fee was paid\)\./, '5h-batch-reverted');
  assert.equal(await sends(), 10, 'a batch fault sent a one-by-one transaction');
  await buy.and(p.locator(':enabled')).waitFor({ timeout: 5000 });
  await set({});
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });

  // 6. a wallet that does not know Base Sepolia is asked to add it; a slow prompt shows where to look; then it goes through
  await set({ unknown: true, slow: 2500 }, { chain: '0x1' });
  await open();
  await sheet.getByText('Your wallet is on Ethereum; Buy will ask it to switch to Base Sepolia (test network).').waitFor();
  await tap();
  await sheet.getByText(/Still waiting for your wallet\. Open the wallet app to confirm or decline it there\./).first().waitFor({ timeout: 10000 })
    .catch(async (e) => { console.log('sheet:', await sheet.innerText(), await p.evaluate(() => window.__wallet.calls.map((c) => c.method))); throw e; });
  await p.screenshot({ path: `${out}/walletfault-6-slow.png`, fullPage: true, caret: 'initial' });
  await sheet.locator('.swap-steps li.st-done').nth(1).waitFor({ timeout: 30000 });
  const added = await p.evaluate(() => window.__wallet.added);
  assert.equal(added?.chainId, '0x14a34'); assert.deepEqual(added?.rpcUrls, ['https://sepolia.base.org']);
  assert.equal(await sheet.locator('.error[role=alert]').count(), 0, 'an old error stayed on a finished swap');
  await sheet.getByText('Done. To swap again').waitFor();
  await p.screenshot({ path: `${out}/walletfault-6-done.png`, fullPage: true, caret: 'initial' });

  // 7. NIGHT-51b: the network switch opens the wallet app, r0's page is hidden, and the user answers after longer than
  // r0's wait (3 s here, 60 s in the app): before, r0 had already said 'The wallet has not answered' and thrown the
  // answer away; now only the time r0 is on screen counts and the swap goes on
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  await set({ away: true }, { chain: '0x2105' });
  await open();
  const before = await sends();
  await tap();
  await p.waitForFunction(() => window.__wallet.calls.some((c) => c.method === 'wallet_switchEthereumChain' && window.__wallet.release));
  await p.evaluate(() => window.__setVis('hidden'));
  await p.waitForTimeout(6000);
  await p.evaluate(() => { window.__setVis('visible'); window.__wallet.release(); });
  await sheet.getByText('Done. To swap again').waitFor({ timeout: 30000 }).catch(async (e) => { console.log('sheet:', await sheet.innerText()); throw e; });
  assert.equal(await sheet.locator('.error[role=alert]').count(), 0, 'an error after the user answered in the wallet app');
  assert.equal(await sends(), before + 2);
  console.log('7-answered-in-wallet-app: done');
  // 7b. a wallet that never answers still gets the stop once r0 has been on screen for the wait
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  await set({ silent: 'eth_requestAccounts' }, { chain: '0x14a34' });
  await open();
  await tap();
  await p.evaluate(() => window.__setVis('hidden'));
  await p.waitForTimeout(5000);
  assert.equal(await sheet.locator('.error[role=alert]').count(), 0, 'the wait ran out while r0 was hidden');
  await p.evaluate(() => window.__setVis('visible'));
  await alert(/^The wallet has not answered for 3 seconds\./, '7b-no-answer-after-return');
  assert.deepEqual(errors, []);
  console.log('walletfaults ok');
} finally { await b.close(); node.close(); }
