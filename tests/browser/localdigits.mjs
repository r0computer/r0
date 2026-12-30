// NIGHT-50b: a phone set to Arabic (ar-EG, Asia/Riyadh) whose keyboard types its own digits. Fails on the faults found
// on 2026-12-29: "buy ١٠٠ USDC of ETH" was not read as an order (no card, it went to the model as a question), and an
// amount typed with those digits into the "Amount you pay" field of the fill-in chip was asked for again and again.
// Now both give the same card as ASCII digits, with the amount shown back in 0-9.
//   R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545 R0_RPC_BASE=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// Usage: node tests/browser/localdigits.mjs <appUrl>
import assert from 'node:assert/strict';
import { chromium, browserName } from './_browser.mjs';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionResult, parseAbi, toFunctionSelector } from 'viem';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
import { auditOrThrow } from './_audit.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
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
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'ar-EG', timezoneId: 'Asia/Riyadh', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  // A fake wallet whose faults the test sets in window.__wallet.f before each tap.
  await ctx.addInitScript(([me, other]) => {
    globalThis.__r0WalletWaitMs = 3000;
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
  await p.addInitScript(() => {
    window.__heard = [];
    const seen = new WeakMap();
    const live = (el) => el.closest('[aria-live],[role=alert],[role=status],[role=log]');
    const obs = new MutationObserver((ms) => { for (const m of ms) { const n = m.target.nodeType === 1 ? m.target : m.target.parentElement; if (!n) continue; const r = live(n) || [...(n.querySelectorAll?.('[aria-live],[role=alert],[role=status]') ?? [])][0]; if (!r) continue; const t = r.textContent.trim(); if (t && seen.get(r) !== t) { seen.set(r, t); window.__heard.push(`${(performance.now()/1000).toFixed(1)} [${r.getAttribute('role') || 'live'}] ${t.slice(0, 160)}`); } } })
      ; const go = () => obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true }); document.documentElement ? go() : addEventListener('DOMContentLoaded', go);
  });
  const focused = () => p.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? 'page' : `${e.tagName.toLowerCase()} ${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 60)}${e.disabled ? ' (disabled)' : ''}`; });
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
  const set = (f, extra = {}) => p.evaluate(([f, x]) => { window.__wallet.f = f; Object.assign(window.__wallet, x); }, [f, extra]);
  // 1. A whole order typed with Arabic-Indic digits
  await box.fill('buy \u0661\u0660\u0660 USDC of ETH');
  const chip = p.locator('.swap-chip');
  await chip.getByRole('button', { name: 'Get a quote' }).waitFor({ timeout: 15000 });
  await chip.getByRole('button', { name: 'Get a quote' }).click();
  await sheet.locator('.swap-short').waitFor({ timeout: 30000 });
  assert.match(await sheet.locator('.swap-short').innerText(), /^100 USDC → about [\d.]+ ETH/, 'the card shows the amount in 0-9');
  await p.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  // 2. An order without an amount: the fill-in chip, answered with Persian digits and the Arabic decimal mark
  await box.fill('swap ETH to USDC');
  const ask = p.getByRole('form', { name: 'Complete the order' });
  await ask.waitFor({ timeout: 15000 });
  await ask.getByRole('textbox', { name: 'Amount you pay' }).fill('\u06f0\u066b\u06f0\u06f1');
  await ask.getByRole('button', { name: 'Get a quote' }).click();
  await sheet.locator('.swap-short').waitFor({ timeout: 30000 });
  assert.match(await sheet.locator('.swap-short').innerText(), /^0\.01 ETH → about [\d.]+ USDC/, 'the fill-in amount on the card');
  await auditOrThrow(p, 'localdigits ar-EG swap card');
  assert.deepEqual(errors, []);
  console.log(`localdigits (${browserName}) ok`);
} finally { await b.close(); node.close(); }
