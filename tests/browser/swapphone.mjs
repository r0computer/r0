// E2E (demo stack), SWAP-phone: the owner's iPhone swap test, done for him on a LOCAL ANVIL FORK of Base mainnet. No real
// phone and no real funds: a fresh throwaway key signs on the fork only. The wallet in the page behaves like MetaMask's
// mobile app browser (window.ethereum with isMetaMask, EIP-6963 announcement, chainChanged events, starts on Ethereum,
// code 4001 when the user declines, no EIP-5792 batching, its own node for reads). Real Uniswap pools, real Chainlink
// feeds and real USDC on the fork; nothing is mocked in r0's quote, simulation, price checks or second check.
// Covers: sign in with a wallet signature (declined once, then signed), connect, "buy 2 USDC of ETH", the card (Base
// mainnet, real funds), a refused network switch, too little ETH for the fee, a price that moved, approve + swap, the
// result read back from the fork (card vs arrived, allowance back to 0), the app closed between approve and swap, and
// (NIGHT-2f) the app closed with the swap confirmed in the wallet afterwards: the reopened card holds Buy until checked.
//   anvil --fork-url https://base-rpc.publicnode.com --host 127.0.0.1 --port 18545 --chain-id 8453 --silent &
//   R0_TRADE_MAINNET=1 R0_RPC_BASE=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
//   R0_BROWSER=webkit R0_DEVICE=iphone node tests/browser/swapphone.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, encodeFunctionData, keccak256, encodeAbiParameters, formatUnits, parseEther, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';

const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-swapphone';
const RPC = process.env.R0_FORK_RPC ?? 'http://127.0.0.1:18545';
fs.mkdirSync(out, { recursive: true });
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', WETH = '0x4200000000000000000000000000000000000006';
const ROUTER = '0x2626664c2603336E57B271c5C0b26F421741e481';
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256)']);
const R2 = parseAbi(['function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)']);
const pub = createPublicClient({ chain: base, transport: http(RPC) });
const rpc = async (method, params = []) => { const j = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw Object.assign(new Error(j.error.message), { rpc: j.error }); return j.result; };
assert.equal(await pub.getChainId(), 8453, 'not a Base mainnet fork');
const snap = await rpc('evm_snapshot'); // every run starts from the same fork state (the pools are moved below)
// USDC (FiatToken) keeps balances in mapping slot 9: give an address USDC on the fork only.
const setUsdc = (who, amt) => rpc('anvil_setStorageAt', [USDC, keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [who, 9n])), toHex(amt, { size: 32 })]);
const usdcOf = (who) => pub.readContract({ address: USDC, abi: ERC20, functionName: 'balanceOf', args: [who] });
const allowanceOf = (who) => pub.readContract({ address: USDC, abi: ERC20, functionName: 'allowance', args: [who, ROUTER] });

// The user's wallet: a throwaway key made for this run (fork only), 0.01 ETH and 10 USDC on the fork.
const acct = privateKeyToAccount(generatePrivateKey());
const ME = acct.address;
const wal = createWalletClient({ chain: base, transport: http(RPC), account: acct });
await rpc('anvil_setBalance', [ME, toHex(parseEther('0.01'))]);
await setUsdc(ME, 10_000_000n);

// What the wallet app does. `faults` are the user's taps in the wallet prompts (decline next signature, decline the
// next network switch, hold the next transaction prompt open until released or dropped).
const W = { chain: '0x1', known: new Set(['0x1', '0x2105']), log: [], faults: { sign: 0, switch: 0, send: 0 }, holdAll: false, pending: [] };
const reject = (code, message) => ({ error: { code, message } });
async function walletRpc(json) {
  const { method, params = [] } = JSON.parse(json);
  W.log.push({ method, params });
  try {
    switch (method) {
      case 'eth_requestAccounts': case 'eth_accounts': return { result: [ME] };
      case 'eth_chainId': return { result: W.chain };
      case 'net_version': return { result: String(parseInt(W.chain, 16)) };
      case 'wallet_requestPermissions': return { result: [{ parentCapability: 'eth_accounts' }] };
      case 'wallet_switchEthereumChain': {
        if (W.faults.switch > 0) { W.faults.switch--; return reject(4001, 'User rejected the request.'); }
        const id = String(params[0]?.chainId).toLowerCase();
        if (!W.known.has(id)) return reject(4902, `Unrecognized chain ID "${id}". Try adding the chain using wallet_addEthereumChain first.`);
        W.chain = id; return { result: null, event: ['chainChanged', id] };
      }
      case 'wallet_addEthereumChain': W.known.add(String(params[0]?.chainId).toLowerCase()); return { result: null };
      case 'wallet_getCapabilities': case 'wallet_sendCalls': return reject(4200, 'The requested method is not supported by this Ethereum provider.');
      case 'personal_sign': {
        if (W.faults.sign > 0) { W.faults.sign--; return reject(4001, 'User rejected the request.'); }
        return { result: await acct.signMessage({ message: { raw: params[0] } }) };
      }
      case 'eth_sendTransaction': {
        const t = params[0];
        if (t.chainId && t.chainId.toLowerCase() !== W.chain) return reject(-32602, `Invalid chainId: ${t.chainId}; the wallet is on ${W.chain}.`);
        if (W.chain !== '0x2105') return reject(-32603, 'Wallet is not on Base');
        if (W.faults.send > 0) { W.faults.send--; return reject(4001, 'User rejected the request.'); }
        if (W.holdAll) { let open; const p = new Promise((ok) => (open = ok)); W.pending.push({ open }); if ((await p) !== 'confirm') return reject(4001, 'User rejected the request.'); }
        // MetaMask estimates the fee first; with too little ETH its Confirm button is greyed out, so the user can only
        // reject. That is what reaches the page.
        const gas = await pub.estimateGas({ account: ME, to: t.to, data: t.data, value: BigInt(t.value ?? 0) }).catch(() => undefined);
        const fee = await pub.estimateFeesPerGas();
        const bal = await pub.getBalance({ address: ME });
        if (gas === undefined || bal < gas * fee.maxFeePerGas + BigInt(t.value ?? 0)) { W.log.push({ method: 'wallet:insufficient-funds' }); return reject(4001, 'User rejected the request.'); }
        return { result: await wal.sendTransaction({ to: t.to, data: t.data, value: BigInt(t.value ?? 0), gas: (gas * 12n) / 10n }) };
      }
      default: return { result: await rpc(method, params) }; // the wallet's own node (eth_call, balances, receipts, …)
    }
  } catch (e) { return reject(e.rpc?.code ?? -32603, String(e.rpc?.message ?? e.message ?? e)); }
}
const INJECT = () => {
  const ls = {};
  const emit = (ev, v) => (ls[ev] ?? []).forEach((f) => { try { f(v); } catch { /* app listener */ } });
  const provider = {
    isMetaMask: true, _metamask: { isUnlocked: async () => true },
    request: async ({ method, params }) => {
      const r = JSON.parse(await window.__mmRpc(JSON.stringify({ method, params })));
      if (window.__mmDebug) console.log('mm', method, JSON.stringify(r).slice(0, 200));
      if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
      if (r.event) setTimeout(() => emit(r.event[0], r.event[1]), 0);
      return r.result;
    },
    on: (ev, f) => { (ls[ev] ??= []).push(f); return provider; },
    removeListener: (ev, f) => { ls[ev] = (ls[ev] ?? []).filter((x) => x !== f); return provider; },
  };
  window.ethereum = provider;
  const info = { uuid: '7a9c2f0e-5e1b-4c4b-9d55-0c1f6f3b1a01', name: 'MetaMask', rdns: 'io.metamask', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' };
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
  window.addEventListener('eip6963:requestProvider', announce); announce();
};

const sends = () => W.log.filter((c) => c.method === 'eth_sendTransaction');
const report = { browser: browserName, account: ME, forkBlock: Number(await pub.getBlockNumber()), steps: [] };
const step = (name, extra = {}) => { report.steps.push({ name, ...extra }); console.log('ok:', name, Object.keys(extra).length ? JSON.stringify(extra) : ''); };
const b = await chromium.launch();
const errors = [];
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName !== 'webkit' ? true : undefined, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
await ctx.exposeFunction('__mmRpc', async (j) => JSON.stringify(await walletRpc(j), (k, v) => (typeof v === 'bigint' ? '0x' + v.toString(16) : v)));
await ctx.addInitScript(INJECT);
async function openApp(first) {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  if (process.env.DBG) { p.on('console', (m) => console.log('console:', m.text().slice(0, 300))); await p.addInitScript(() => { window.__mmDebug = 1; }); }
  await p.goto(url);
  if (first) {
    await p.getByText('Skip intro').click();
    await p.getByRole('button', { name: 'Other ways' }).click();
    // 1. Sign in with a wallet signature: declined once in the wallet, then signed.
    W.faults.sign = 1;
    await p.getByRole('button', { name: 'Use a wallet signature' }).click();
    await p.getByText(/You declined in the wallet\. Nothing was signed or sent\./).waitFor({ timeout: 30000 });
    step('sign-in declined: plain message, nothing signed');
    const again = p.getByRole('button', { name: 'Use a wallet signature' });
    if (!(await again.isVisible())) await p.getByRole('button', { name: 'Other ways' }).click(); // APP-look: the sheet closes with the message
    await again.click();
  } else {
    await p.getByRole('button', { name: 'Unlock' }).click();
  }
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 60000 });
  return p;
}
const openSheet = async (p, text) => {
  const box = p.getByRole('textbox', { name: 'Message' });
  await box.fill(text);
  await p.locator('.swap-chip').getByText(/on Base\. Real funds/).waitFor({ timeout: 15000 });
  await p.locator('.swap-chip').getByRole('button', { name: 'Get a quote' }).click();
  const sheet = p.getByRole('dialog', { name: 'Swap on Base' });
  await sheet.locator('.swap-short').waitFor({ timeout: 60000 });
  await sheet.getByText(/Simulated on the latest Base state: it works/).waitFor({ timeout: 60000 });
  return sheet;
};
const buyBtn = (sheet) => sheet.getByRole('button', { name: 'Buy', exact: true });
const enabledBuy = (sheet) => sheet.locator('button:enabled', { hasText: 'Buy' }).waitFor({ timeout: 60000 });
const shot = (p, n) => p.screenshot({ path: `${out}/swapphone-${n}.png`, fullPage: true, caret: 'initial' });

try {
  let p = await openApp(true);
  assert.ok(W.log.some((c) => c.method === 'personal_sign'), 'no wallet signature at sign-in');
  step('sign-in with a wallet signature');
  // 2. Connect the wallet in Account.
  await p.getByRole('button', { name: 'Menu', exact: true }).click();
  await accountPage(p, 'Wallet');
  await (await walletBtn(p, 'Connect browser wallet')).click();
  await p.locator('.wallet-card').getByText(ME).waitFor({ timeout: 30000 });
  await p.keyboard.press('Escape');
  step('wallet connected');

  // 3. "buy 2 USDC of ETH": the chip and card name Base mainnet and real funds.
  let sheet = await openSheet(p, 'buy 2 USDC of ETH');
  const top = await sheet.innerText();
  assert.match(top, /Base mainnet: real funds/);
  assert.match(await sheet.locator('.swap-short').innerText(), /2 USDC → about [\d.]+ ETH[\s\S]*at least [\d.]+ ETH[\s\S]*Base/);
  await sheet.getByText(/Your wallet is on Ethereum; Buy will ask it to switch to Base/).waitFor();
  await sheet.locator('.swap-details summary').click();
  const card = await sheet.locator('.swap-card').innerText();
  assert.match(card, /Network\s+Base$/m);
  assert.match(card, new RegExp(`Tokens\\s+USDC ${USDC}, ETH \\(native ETH\\): both on r0's fixed list`, 'i'));
  const quoted = Number(/You receive \(quoted\)\s+([\d.]+) ETH/.exec(card)?.[1]);
  const minimum = Number(/at least ([\d.]+) ETH/.exec(await sheet.locator('.swap-short').innerText())?.[1]);
  assert.ok(quoted > 0 && minimum > 0 && minimum <= quoted, `card numbers: ${quoted} / ${minimum}`);
  await sheet.locator('.swap-details summary').click();
  await shot(p, 'card');
  step('card: Base mainnet, real funds, fixed token addresses', { quoted, minimum });

  // 4. Wrong network: the wallet is on Ethereum and the user declines the switch.
  await enabledBuy(sheet);
  W.faults.switch = 1;
  await buyBtn(sheet).click();
  await sheet.locator('.error').waitFor({ timeout: 30000 });
  const switchErr = await sheet.locator('.error').innerText();
  assert.match(switchErr, /Nothing was sent/, switchErr);
  assert.equal(sends().length, 0, 'sent after a refused switch');
  assert.equal(W.chain, '0x1');
  step('wrong network, switch declined: nothing sent', { text: switchErr });

  // 5. Too little ETH for the network fee: stopped before the wallet is asked.
  const ethBefore = await pub.getBalance({ address: ME });
  await rpc('anvil_setBalance', [ME, toHex(1_000_000_000n)]); // 1 gwei of ETH
  await enabledBuy(sheet);
  await buyBtn(sheet).click();
  await sheet.locator('.error').filter({ hasText: /fee/i }).waitFor({ timeout: 60000 });
  const gasErr = await sheet.locator('.error').innerText();
  assert.match(gasErr, /ETH/); assert.match(gasErr, /Nothing was sent/);
  assert.equal(sends().length, 0, 'the wallet was asked although the fee could not be paid');
  assert.equal((await sheet.innerText()).split('too little for the network fee').length, 2, 'the fee stop is said twice');
  await sheet.getByRole('button', { name: 'Add ETH' }).waitFor(); // the button offers a way to get ETH (opens Account)
  await shot(p, 'noeth');
  step('too little ETH for the fee: stopped before the wallet', { text: gasErr });
  await rpc('anvil_setBalance', [ME, toHex(ethBefore)]);

  // 6. The price moves after the card was shown: a large buy of ETH by someone else in the same pool.
  const whale = '0x00000000000000000000000000000000000a11ce';
  await rpc('anvil_setBalance', [whale, toHex(parseEther('1'))]);
  await setUsdc(whale, 4_000_000_000_000n);
  await rpc('anvil_impersonateAccount', [whale]);
  // Someone else buys ETH in every WETH/USDC pool tier until its price is about 1.5% higher (a price limit stops the
  // swap there): more than the card's 0.5% slippage, less than the 3% gap to Chainlink that would stop the trade.
  const FACTORY = '0x33128a8fC17869897dcE68Ed026d694621f6FDfD';
  const POOL = parseAbi(['function slot0() view returns (uint160 sqrtPriceX96,int24,uint16,uint16,uint16,uint8,bool)', 'function getPool(address,address,uint24) view returns (address)']);
  const moveAll = async () => {
    await rpc('eth_sendTransaction', [{ from: whale, to: USDC, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [ROUTER, 2n ** 255n] }) }]);
    const moved = [];
    for (const fee of [100, 500, 3000, 10000]) {
      const pool = await pub.readContract({ address: FACTORY, abi: POOL, functionName: 'getPool', args: [WETH, USDC, fee] });
      if (/^0x0+$/.test(pool)) continue;
      const [sp] = await pub.readContract({ address: pool, abi: POOL, functionName: 'slot0' });
      const h = await rpc('eth_sendTransaction', [{ from: whale, to: ROUTER, gas: '0x2dc6c0', data: encodeFunctionData({ abi: R2, functionName: 'exactInputSingle', args: [{ tokenIn: USDC, tokenOut: WETH, fee, recipient: whale, amountIn: 1_000_000_000_000n, amountOutMinimum: 0n, sqrtPriceLimitX96: (sp * 10075n) / 10000n }] }) }]);
      const rc = await pub.waitForTransactionReceipt({ hash: h });
      const [sp2] = await pub.readContract({ address: pool, abi: POOL, functionName: 'slot0' });
      moved.push({ fee, status: rc.status, priceUpPct: Number(((sp2 * sp2 * 10000n) / (sp * sp))) / 100 - 100 });
    }
    return moved;
  };
  // fresh card first (the earlier one may have refreshed itself), then move every pool tier r0 quotes
  // A first move loads the pools' state into the fork (slow), then is undone: the real move below takes a moment, so the
  // card (which refreshes itself after 30 s) still shows the old price when Buy is tapped.
  const warm = await rpc('evm_snapshot'); await moveAll(); await rpc('evm_revert', [warm]);
  await sheet.getByRole('button', { name: 'New quote' }).click();
  await sheet.locator('button:enabled', { hasText: 'New quote' }).waitFor({ timeout: 60000 }); // the quote is in
  await sheet.getByText(/Simulated on the latest Base state: it works/).waitFor({ timeout: 60000 });
  const t0 = Date.now();
  const moves = await moveAll();
  console.log('move took', Date.now() - t0, 'ms');
  console.log('pool moves', JSON.stringify(moves));
  await enabledBuy(sheet);
  await buyBtn(sheet).click();
  await sheet.getByText(/The price moved since this card was shown: .*Nothing was sent/).waitFor({ timeout: 60000 });
  assert.equal(sends().length, 0, 'sent after the price moved');
  const movedText = await sheet.locator('.error').innerText();
  await shot(p, 'moved');
  step('price moved: stopped, new card shown', { text: movedText, moves });

  // 6b. The user declines the approval (transaction signature) in the wallet: nothing sent, Buy comes back.
  await sheet.getByText(/Simulated on the latest Base state: it works/).waitFor({ timeout: 60000 });
  await enabledBuy(sheet);
  W.faults.send = 1;
  const nd = sends().length;
  await buyBtn(sheet).click();
  await sheet.getByText(/^You declined in the wallet\. Nothing was sent\./).waitFor({ timeout: 60000 });
  assert.equal(sends().length - nd, 1); assert.equal(await allowanceOf(ME), 0n);
  step('approval declined in the wallet: nothing sent', { text: await sheet.locator('.error').innerText() });

  // 7. The trade: approve, then swap, signed in the wallet; the result read back from the fork.
  await sheet.getByText(/Simulated on the latest Base state: it works/).waitFor({ timeout: 60000 });
  await enabledBuy(sheet);
  const card2 = await sheet.locator('.swap-short').innerText();
  const min2 = Number(/at least ([\d.]+) ETH/.exec(card2)?.[1]);
  const [e0, u0] = [await pub.getBalance({ address: ME }), await usdcOf(ME)];
  const n0 = sends().length;
  await buyBtn(sheet).click();
  await sheet.locator('.swap-steps li.st-done').nth(1).waitFor({ timeout: 120000 });
  await sheet.getByText(/^Done\. To swap again/).waitFor();
  assert.equal(W.chain, '0x2105', 'the wallet was not switched to Base');
  const tx = sends().slice(n0).map((c) => c.params[0]);
  assert.equal(tx.length, 2, 'expected approve + swap');
  assert.equal(tx[0].to.toLowerCase(), USDC.toLowerCase());
  assert.equal(tx[1].to.toLowerCase(), ROUTER.toLowerCase());
  const [e1, u1, al1] = [await pub.getBalance({ address: ME }), await usdcOf(ME), await allowanceOf(ME)];
  assert.equal(u0 - u1, 2_000_000n, 'did not pay exactly 2 USDC');
  assert.equal(al1, 0n, 'approval left behind');
  // ETH arrived: balance change plus the fees paid, read from the receipts
  const links = await sheet.locator('.swap-steps a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  assert.ok(links.every((h) => h.startsWith('https://basescan.org/tx/')), JSON.stringify(links));
  const hashes = links.map((h) => h.split('/').pop());
  let fees = 0n;
  for (const h of hashes) { const rc = await pub.getTransactionReceipt({ hash: h }); assert.equal(rc.status, 'success'); fees += rc.gasUsed * rc.effectiveGasPrice + (rc.l1Fee ?? 0n); }
  const got = Number(formatUnits(e1 - e0 + fees, 18));
  assert.ok(got >= min2, `received ${got} ETH, below the card's minimum ${min2}`);
  await shot(p, 'done');
  step('approve + swap signed; result read back from the fork', { minimumOnCard: min2, arrivedEth: got, paidUsdc: 2, feesEth: Number(formatUnits(fees, 18)), allowanceAfter: 0 });

  // 8. The app is closed in the middle: approve confirmed, the swap prompt still open in the wallet; the page closes
  // and the wallet drops the prompt. Reopen, sign in again, ask again: no second approval, the swap goes through.
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  sheet = await openSheet(p, 'buy 2 USDC of ETH');
  await enabledBuy(sheet);
  const n1 = sends().length;
  W.holdAll = true; W.pending = []; // the user takes their time in the wallet
  await buyBtn(sheet).click();
  const until = async (f, what) => { for (let i = 0; i < 600; i++) { if (await f()) return; await p.waitForTimeout(100); } throw new Error('timed out: ' + what); };
  await until(() => W.pending.length === 1, 'approve prompt');
  W.pending[0].open('confirm');
  await until(() => W.pending.length === 2, 'swap prompt'); // the approval was mined, the swap prompt is open
  assert.equal(await allowanceOf(ME), 2_000_000n, 'the approval should be in place');
  await p.close(); // the user closes the app (the tab) with the wallet prompt open
  W.pending[1].open('drop'); W.holdAll = false;
  await new Promise((ok) => setTimeout(ok, 500));
  assert.equal(await allowanceOf(ME), 2_000_000n, 'the approval should stay after closing');
  assert.equal(sends().length - n1, 2);
  step('app closed between approve and swap: approval stays, nothing swapped');
  p = await openApp(false);
  const u2 = await usdcOf(ME);
  sheet = await openSheet(p, 'buy 2 USDC of ETH');
  await enabledBuy(sheet);
  assert.doesNotMatch(await sheet.innerText(), /Your wallet asks twice/, 'asks for a second approval');
  const n2 = sends().length;
  await buyBtn(sheet).click();
  await sheet.locator('.swap-steps li.st-done').first().waitFor({ timeout: 120000 });
  await sheet.getByText(/^Done\. To swap again/).waitFor();
  const tx2 = sends().slice(n2).map((c) => c.params[0]);
  assert.equal(tx2.length, 1, 'expected only the swap after reopening');
  assert.equal(tx2[0].to.toLowerCase(), ROUTER.toLowerCase());
  assert.equal(u2 - (await usdcOf(ME)), 2_000_000n);
  assert.equal(await allowanceOf(ME), 0n);
  await shot(p, 'reopened');
  step('reopened: one swap, no second approval, allowance back to 0');

  // 9. NIGHT-2f: the app is closed with the swap prompt open, and the user then CONFIRMS in the wallet: the trade goes
  // out although r0's page is gone. Reopened, the card must not let the same order go out a second time unseen.
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  sheet = await openSheet(p, 'buy 2 USDC of ETH');
  await enabledBuy(sheet);
  const u3 = await usdcOf(ME);
  W.holdAll = true; W.pending = [];
  await buyBtn(sheet).click();
  await until(() => W.pending.length === 1, 'approve prompt (9)');
  W.pending[0].open('confirm');
  await until(() => W.pending.length === 2, 'swap prompt (9)');
  await p.close();
  W.pending[1].open('confirm'); W.holdAll = false; // sent by the wallet after the page closed
  for (let i = 0; i < 100 && u3 - (await usdcOf(ME)) !== 2_000_000n; i++) await new Promise((ok) => setTimeout(ok, 200));
  assert.equal(u3 - (await usdcOf(ME)), 2_000_000n, 'the wallet should have swapped after the page closed');
  step('app closed, then the swap confirmed in the wallet: the trade went out unseen by r0');
  p = await openApp(false);
  const n3 = sends().length;
  sheet = await openSheet(p, 'buy 2 USDC of ETH');
  const note = sheet.locator('.swap-asked');
  await note.waitFor({ timeout: 30000 });
  assert.match(await note.innerText(), /r0 asked your wallet for "2 USDC to ETH on Base", and r0 was closed before the wallet answered\. This account has sent a transaction since then, so that trade may have gone through\. Check your wallet's activity list/);
  await p.waitForTimeout(1500);
  assert.equal(await buyBtn(sheet).isDisabled(), true, 'Buy must wait until the user checked');
  await shot(p, 'asked-since');
  await note.getByRole('button', { name: 'I checked my wallet' }).click();
  await note.waitFor({ state: 'detached' });
  await enabledBuy(sheet);
  assert.equal(sends().length, n3, 'nothing was sent by reopening');
  // a third reopen after the user said they checked: no note again
  await p.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  sheet = await openSheet(p, 'buy 2 USDC of ETH');
  await enabledBuy(sheet);
  assert.equal(await sheet.locator('.swap-asked').count(), 0);
  step('reopened: the card says the earlier trade may have gone through and holds Buy until the user checked');

  assert.deepEqual(errors, []);
  report.ok = true;
  console.log(JSON.stringify({ ok: true, steps: report.steps.length }));
} catch (e) {
  console.error(e); report.ok = false; report.error = String(e?.message ?? e).slice(0, 2000);
  for (const pg of ctx.pages()) console.log((await pg.locator('.swap-sheet').innerText().catch(() => '')).slice(-1500) || (await pg.locator('body').innerText().catch(() => '')).slice(0, 1500));
  console.log(JSON.stringify({ ok: false, errors, last: W.log.slice(-8).map((x) => x.method) })); process.exitCode = 1;
} finally {
  fs.writeFileSync(`${out}/swapphone-report.json`, JSON.stringify(report, null, 2));
  await b.close();
  await rpc('evm_revert', [snap]).catch(() => {});
}
