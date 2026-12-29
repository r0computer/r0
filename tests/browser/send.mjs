// E2E (demo stack), W-suite B2: the Send tab of the Wallet sheet with a browser wallet, desktop and a 390 px phone.
// Switched off in production; this stack turns it on:
//   R0_WALLET_ACTIONS=1 R0_RPC_BASE=http://127.0.0.1:18545 R0_RPC_ETHEREUM=http://127.0.0.1:18545/eth R0_SOURCE_REGISTRY=http://127.0.0.1:18545/src bash scripts/demo-stack.sh start
// Checks: a look-alike of a saved address is blocked (no Send button, no wallet request); above 100 USD stops before
// the wallet is asked; Send waits for the "I compared the full address" tick; a signed send to the saved entry is
// exactly USDC.transfer(entry, amount) on Base, the receipt is read and "Sent" shown; the form is locked while it runs.
// NIGHT-2ad: the page dies while the wallet is open and the wallet sends anyway: the next review card says so and holds
// Send until "I checked my wallet".
// Usage: node tests/browser/send.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import { pickOption } from './_select.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionData, encodeFunctionResult, parseAbi, toEventSelector } from 'viem';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-send';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const ME = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', ADA = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const LOOKALIKE = '0x3C44' + 'ee'.repeat(16) + '93BC';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', ETH_FEED = '0x71041dddad3595f9ced3dccfbe3d1f4b0a16bb70', USDC_FEED = '0x7e860098f58bbfc8648a4311b374b1d669a2bc6b';
const TRANSFER = toEventSelector('Transfer(address,address,uint256)');
const AGG = parseAbi(['function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)']);
const T = parseAbi(['function transfer(address,uint256)']);
const feed = (usd) => encodeFunctionResult({ abi: AGG, functionName: 'latestRoundData', result: [1n, BigInt(Math.round(usd * 1e8)), 0n, BigInt(Math.floor(Date.now() / 1000) - 60), 1n] });
const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const sims = []; let receipts = 0, ethBal = 10n ** 18n, txCount = 10;
const SAFE = '0x' + '5afe'.repeat(10);
const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/src/')) { res.end(JSON.stringify({ match: 'exact_match' })); return; }
    res.end(JSON.stringify(JSON.parse(b).map((c) => {
      const ok = (result) => ({ jsonrpc: '2.0', id: c.id, result });
      const p = c.params;
      switch (c.method) {
        case 'eth_getBalance': return ok('0x' + ethBal.toString(16));
        case 'eth_gasPrice': return ok('0x' + (5_000_000n).toString(16));
        case 'eth_call': {
          const t = p[0].to.toLowerCase();
          if (t === ETH_FEED) return ok(feed(3000));
          if (t === USDC_FEED) return ok(feed(1));
          if (t === USDC && p[0].data.startsWith('0x70a08231')) return ok('0x' + (500n * 10n ** 6n).toString(16));
          return ok('0x'); // no name records
        }
        case 'eth_simulateV1': {
          const call = p[0].blockStateCalls[0].calls[0]; sims.push(call);
          const d = decodeFunctionData({ abi: T, data: call.data });
          return ok([{ calls: [{ status: '0x1', returnData: '0x' + '0'.repeat(63) + '1', logs: [{ address: USDC, topics: [TRANSFER, pad(call.from), pad(d.args[0])], data: '0x' + d.args[1].toString(16).padStart(64, '0') }] }] }]);
        }
        case 'eth_getCode': return ok(p[0].toLowerCase() === USDC || (p[0].toLowerCase() === SAFE && req.url.startsWith('/eth')) ? '0x6080' : '0x'); // NIGHT-2am: SAFE is a contract on Ethereum only
        case 'eth_getTransactionCount': return ok('0x' + txCount.toString(16));
        case 'eth_getTransactionReceipt': receipts++; return ok({ status: '0x1', transactionHash: p[0] });
      }
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected ' + c.method } };
    })));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [];
const r = {};
let page; // the open page, for the dump on failure
try {
  for (const [name, viewport, touch] of [['desktop', { width: 1280, height: 820 }, false], ['mobile', { width: 390, height: 844 }, true]]) {
    sims.length = 0;
    const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
    await ctx.addInitScript(([me]) => {
      globalThis.__r0WalletWaitMs = 3000;
      const W = window.__wallet = { calls: [], chain: '0x2105', acct: me, slow: 0 };
      window.ethereum = { request: async ({ method, params }) => {
        W.calls.push({ method, params });
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [W.acct];
        if (method === 'eth_chainId') return W.chain;
        if (method === 'wallet_switchEthereumChain') { W.chain = params[0].chainId; return null; }
        if (method === 'eth_sendTransaction') { if (W.hold) return new Promise(() => {}); if (W.slow) await new Promise((ok) => setTimeout(ok, W.slow)); return '0x' + 'cd'.repeat(32); }
        throw Object.assign(new Error('unsupported ' + method), { code: 4200 });
      } };
    }, [ME]);
    const p = await ctx.newPage(); page = p;
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(url);
    await p.getByText('Skip intro').click();
    await p.getByText('Device key only').click();
    await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
    await p.getByRole('button', { name: 'Wallet', exact: true }).click();
    const sheet = p.getByRole('dialog', { name: 'Wallet' });
    await sheet.waitFor();
    // a saved entry first
    await sheet.getByRole('tab', { name: 'Address book' }).click();
    await p.getByRole('button', { name: 'Add an address' }).click();
    await p.locator('#bk-addr').fill(ADA);
    await p.locator('#bk-label').fill('Ada');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await sheet.getByText('Ada', { exact: true }).waitFor();
    // NIGHT-2u: a look-alike of Ada cannot be saved (address poisoning), nor a second "Ada"
    await p.getByRole('button', { name: 'Add an address' }).click();
    await p.locator('#bk-addr').fill(LOOKALIKE.toLowerCase()); // (its mixed case is not a valid checksum)
    await p.locator('#bk-label').fill('Ada new');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await sheet.getByText(/^Not saved: .* looks like your saved address "Ada" but is a different one/).waitFor({ timeout: 15000 });
    await p.locator('#bk-addr').fill('0x90F79bf6EB2c4f870365E785982E1f101E93b906');
    await p.locator('#bk-label').fill('ada');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await sheet.getByText(/^Not saved: "Ada" is already the label of/).waitFor({ timeout: 15000 });
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
    await sheet.getByRole('tab', { name: 'Send' }).click();
    const sends = () => p.evaluate(() => window.__wallet.calls.filter((c) => c.method === 'eth_sendTransaction'));

    // 1. a look-alike of Ada, pasted: blocked
    await p.locator('#send-to').fill(LOOKALIKE);
    await p.locator('#send-amount').fill('25');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await sheet.getByRole('alert').filter({ hasText: /looks like your saved address "Ada".*Not sent/ }).waitFor({ timeout: 30000 });
    assert.equal(await p.getByRole('button', { name: 'Send from my wallet' }).count(), 0);
    await p.screenshot({ path: `${out}/b2-lookalike-${name}.png`, caret: 'initial' });
    await auditOrThrow(p, `send lookalike ${name}`, { dialog: '[role=dialog]' });

    // NIGHT-2g: the USDC contract itself pasted as the recipient: blocked; a mistyped checksum: refused
    await p.locator('#send-to').fill('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await sheet.getByRole('alert').filter({ hasText: /is the USDC token contract itself, not a wallet: anything sent there is lost for good\. Not sent\./ }).waitFor({ timeout: 30000 });
    assert.equal(await p.getByRole('button', { name: 'Send from my wallet' }).count(), 0);
    await p.locator('#send-to').fill('0x90F79bf6EB2c4f870365E785982E1f101E93b906'.replace('F7', 'f7'));
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await sheet.getByText(/do not match its checksum\. Check it with the recipient\. Nothing was sent\./).waitFor({ timeout: 30000 });
    assert.equal(await p.getByRole('button', { name: 'Send from my wallet' }).count(), 0);
    // NIGHT-2s: a name with a Cyrillic look-alike letter is named, not followed
    await p.locator('#send-to').fill('vit\u0430lik.eth');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await sheet.getByText(/"\u0430" \(U\+0430\)\. Letters from other alphabets can look exactly like a-z.*Nothing was sent\./).waitFor({ timeout: 30000 });
    assert.equal(await p.getByRole('button', { name: 'Send from my wallet' }).count(), 0);
    // NIGHT-2am: a smart wallet on Ethereum with nothing at that address on Base: warned first, the user still decides
    await p.locator('#send-to').fill(SAFE);
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await sheet.getByText(/Careful: this address is a smart wallet \(a contract, such as a Safe\) on Ethereum, but there is no wallet at this address on Base yet\./).waitFor({ timeout: 30000 });
    if (name === 'mobile') await p.screenshot({ path: `${out}/b2-ethonly-${name}.png`, caret: 'initial' });
    await sheet.getByRole('button', { name: 'Change', exact: true }).click(); // back to the form; nothing sent
    assert.equal((await sends()).length, 0);

    // 2. Ada from the address book, 150 USDC: above the limit, stopped before the wallet is asked
    await p.locator('#send-book').click();
    await p.getByRole('option', { name: /^Ada/ }).click();
    assert.equal(await p.locator('#send-to').count(), 0, 'the typed field is gone once an entry is picked');
    // NIGHT-2r: a comma keypad: "1,500" is asked about, "150,0" is read as 150 and shown back with a dot
    await p.locator('#send-amount').fill('1,500');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await sheet.getByRole('alert').filter({ hasText: /Is 1,500 meant as 1500 or as 1\.500\?/ }).waitFor({ timeout: 30000 });
    await p.locator('#send-amount').fill('150,0');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    const card = sheet.getByRole('group', { name: 'Review the send' });
    await card.waitFor({ timeout: 30000 });
    // NIGHT-2t: ETH shows its dollar value on the card (Chainlink price 3000 on the mock node: 0.01 ETH is about 30 USD)
    await pickOption(p, '#send-asset', 'ETH');
    // NIGHT-2y: All = the whole balance, here 1 ETH (3000 USD): capped at 99 USD's worth; another asset clears it
    await sheet.getByRole('button', { name: 'All', exact: true }).click();
    await sheet.getByRole('status').filter({ hasText: /^Your whole balance is 1 ETH, about 3000 USD; r0 sends at most 100 USD at a time, so the amount is set to 0\.033 ETH \(about 99 USD\)\.$/ }).waitFor({ timeout: 30000 });
    assert.equal(await p.locator('#send-amount').inputValue(), '0.033');
    await pickOption(p, '#send-asset', 'USDC');
    assert.equal(await p.locator('#send-amount').inputValue(), '', 'an All amount kept for another asset');
    await sheet.getByRole('button', { name: 'All', exact: true }).click();
    await sheet.getByRole('status').filter({ hasText: /so the amount is set to 99 USDC/ }).waitFor({ timeout: 30000 });
    await pickOption(p, '#send-asset', 'ETH');
    await p.locator('#send-amount').fill('0,01');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await card.getByText(/Send 0\.01 ETH on Base/).waitFor({ timeout: 30000 });
    assert.match(await card.innerText(), /Send 0\.01 ETH on Base\s*\(about 30 USD\)/);
    await pickOption(p, '#send-asset', 'USDC');
    // NIGHT-50b: an Arabic phone keypad types its own digits and decimal mark: read as 150, shown back in 0-9
    await p.locator('#send-amount').fill('١٥٠٫٠');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await card.getByText('Send 150 USDC on Base').waitFor({ timeout: 30000 });
    const ct = await card.innerText();
    assert.match(ct, /Send 150 USDC on Base/);
    assert.match(ct, /0x 3C44 CdDd B6a9 00fa 2b58 5dd2 99e0 3d12 FA42 93BC/);
    assert.match(ct, /Ada\s*\(your label\)/);
    // NIGHT-2t: the limit is said on the review card, before the address is compared; no Send button
    await card.getByRole('alert').filter({ hasText: /150 USDC is about 150 USD, above r0's limit of 100 USD per send\. Nothing was sent\./ }).waitFor({ timeout: 30000 });
    const go = p.getByRole('button', { name: 'Send from my wallet' });
    assert.equal(await go.count(), 0, 'Send offered above the limit');
    assert.equal((await sends()).length, 0);

    // 3. 25 USDC to Ada: the one transfer, form locked while the wallet is open, then Sent
    await p.locator('#send-amount').fill('25');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await card.waitFor();
    assert.doesNotMatch(await card.innerText(), /about .* USD\)/, 'USDC needs no dollar line');
    await card.getByLabel('I compared the full address with the one the recipient gave me').check();
    // NIGHT-2x: no ETH for the network fee: said before the wallet is asked; with ETH back, the same card sends
    ethBal = 0n;
    await go.click();
    await sheet.getByText(/Your wallet holds no ETH on Base, and the network fee for a USDC send is paid in ETH\. Nothing was sent\./).waitFor({ timeout: 30000 });
    assert.equal((await sends()).length, 0, 'wallet asked without ETH for the fee');
    ethBal = 10n ** 18n;
    await p.evaluate(() => { window.__wallet.slow = 1500; });
    await go.click();
    await sheet.getByText(/Confirm it in your wallet: 25 USDC to 0x3C44…93BC/).waitFor({ timeout: 30000 });
    assert.equal(await p.locator('#send-amount').isDisabled(), true, 'form not locked while sending');
    await sheet.getByRole('status').filter({ hasText: /Sent: 25 USDC arrived on Base/ }).waitFor({ timeout: 30000 });
    const tx = (await sends()).at(-1).params[0];
    assert.deepEqual(tx, { from: ME, to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', data: encodeFunctionData({ abi: T, functionName: 'transfer', args: [ADA, 25_000_000n] }), value: '0x0', chainId: '0x2105' });
    assert.equal((await sends()).length, 1);
    assert.ok(sims.length >= 1 && sims.every((s) => s.from === ME), JSON.stringify(sims));
    assert.ok(receipts >= 1);
    assert.equal(await p.getByText('Something outside r0 changed').count(), 0, 'page watch warning');
    await p.screenshot({ path: `${out}/b2-sent-${name}.png`, caret: 'initial' });
    await auditOrThrow(p, `send done ${name}`, { dialog: '[role=dialog]' });
    assert.equal(await sheet.locator('#send-save-label').count(), 0, 'save offered for a picked entry');

    // NIGHT-2z: Ada again right after: the review card says the 25 USDC went there minutes ago
    await p.locator('#send-amount').fill('25');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await card.getByRole('alert').filter({ hasText: /^You already sent 25 USDC to this address a minute ago from this page, and it arrived \(transaction 0x[0-9a-f]{8}…\)\. Sending now sends again/ }).waitFor({ timeout: 30000 });
    assert.equal((await sends()).length, 1, 'sent again without a tap');

    // NIGHT-2v: 5 USDC to a typed address that arrived: offer to save it; saved, it is in the book
    const BEA = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
    await p.locator('#send-amount').fill('5');
    await p.locator('#send-book').click();
    await p.getByRole('option', { name: /None: type below/ }).click();
    await p.locator('#send-to').fill(BEA);
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await card.waitFor();
    await card.getByLabel('I compared the full address with the one the recipient gave me').check();
    await go.click();
    await sheet.getByRole('status').filter({ hasText: /Sent: 5 USDC arrived on Base/ }).waitFor({ timeout: 30000 });
    await sheet.locator('#send-save-label').fill('Bea');
    await sheet.getByRole('button', { name: 'Save', exact: true }).click();
    await sheet.getByText('Saved as "Bea" in your address book. Next time, pick it from there.').waitFor();
    await sheet.getByRole('tab', { name: 'Address book' }).click();
    await sheet.getByText('Bea', { exact: true }).waitFor();
    // NIGHT-2ad: the page is gone (reloaded) while the wallet is open; the wallet sends it anyway. Back in r0, the next
    // review card says that send may have gone through and holds Send until the user checked the wallet.
    await sheet.getByRole('tab', { name: 'Send' }).click();
    await p.locator('#send-book').click();
    await p.getByRole('option', { name: /^Bea/ }).click();
    await p.locator('#send-amount').fill('5');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await card.waitFor({ timeout: 30000 });
    await card.getByLabel('I compared the full address with the one the recipient gave me').check();
    await p.evaluate(() => { window.__wallet.hold = true; });
    await go.click();
    await sheet.getByText(/Confirm it in your wallet: 5 USDC to 0x90F7…b906/).waitFor({ timeout: 30000 });
    await p.waitForFunction(() => window.__wallet.calls.some((c) => c.method === 'eth_sendTransaction' && /^0xa9059cbb0+90f79bf6/i.test(c.params[0].data) && window.__wallet.hold));
    const nBefore = (await sends()).length;
    await p.reload();
    txCount = 11; // the wallet sent it after the page was gone
    const unlock = p.getByRole('button', { name: 'Unlock' });
    await Promise.race([unlock.waitFor({ timeout: 30000 }).then(() => unlock.click()), p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 })]);
    await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 60000 });
    await p.getByRole('button', { name: 'Wallet', exact: true }).click();
    await sheet.waitFor();
    await sheet.getByRole('tab', { name: 'Send' }).click();
    await p.locator('#send-book').click();
    await p.getByRole('option', { name: /^Bea/ }).click();
    await p.locator('#send-amount').fill('5');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    const warn = card.locator('.swap-asked');
    await warn.waitFor({ timeout: 30000 });
    assert.match(await warn.innerText(), /r0 asked your wallet for "5 USDC to 0x90F7…b906 on Base", and r0 was closed before the wallet answered\. This account has sent a transaction since then, so that send may have gone through\. Check your wallet's activity list and your balance before you send again\./);
    await card.getByLabel('I compared the full address with the one the recipient gave me').check();
    assert.equal(await go.isDisabled(), true, 'Send must wait until the user checked');
    await p.screenshot({ path: `${out}/b2-asked-${name}.png`, caret: 'initial' });
    // NIGHT-47b: the full address to compare breaks only between its 4-character groups (seen cut as '982' / 'E' at 320 px)
    const groups = await p.locator('.send-addr span').evaluateAll((els) => els.map((e) => ({ t: e.textContent, n: e.getClientRects().length })));
    assert.equal(groups.length, 11, 'address shown as 0x + 10 groups');
    assert.deepEqual(groups.filter((g) => g.n !== 1), [], 'no address group split across lines');
    await auditOrThrow(p, `send asked ${name}`, { dialog: '[role=dialog]' });
    await warn.getByRole('button', { name: 'I checked my wallet' }).click();
    await warn.waitFor({ state: 'detached' });
    assert.equal(await go.isDisabled(), false);
    assert.equal((await sends()).length, 0, 'a send went out from the reopened page by itself'); // (fresh page: its own call log)
    assert.ok(nBefore >= 1);
    // after "I checked": the next review has no note
    await p.locator('#send-amount').fill('4');
    await sheet.getByRole('button', { name: 'Review', exact: true }).click();
    await card.getByText('Send 4 USDC on Base').waitFor({ timeout: 30000 });
    await p.waitForTimeout(800);
    assert.equal(await card.locator('.swap-asked').count(), 0);
    txCount = 10;
    r[name] = 'ok';
    await ctx.close();
  }
  assert.deepEqual(errors.filter((e) => !/favicon/.test(e)), []);
  console.log(JSON.stringify({ ok: true, ...r }));
} catch (e) {
  console.error(e);
  if (page) { await page.screenshot({ path: `${out}/fail.png`, caret: 'initial' }).catch(() => {}); console.log('dialog at failure:', (await page.locator('[role=dialog]').last().innerText({ timeout: 2000 }).catch(() => '')).slice(0, 2500)); }
  console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); node.close(); }
