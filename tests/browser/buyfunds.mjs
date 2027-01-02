// NIGHT-2m (demo stack): buying credits from a wallet without enough test USDC. The payment service refuses with its
// code word (invalid_exact_evm_insufficient_balance); the screen says it in plain words, with the faucet, and that
// nothing was paid. A fake facilitator on 127.0.0.1:18547 answers; start the stack with
//   R0_X402_FACILITATOR=http://127.0.0.1:18547 R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545
// Usage: node tests/browser/buyfunds.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
let verifies = 0;
const fac = createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', () => {
  const a = q.url.endsWith('/supported') ? { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} }
    : q.url.endsWith('/verify') ? (verifies++, { isValid: false, invalidReason: 'invalid_exact_evm_insufficient_balance' }) : { success: false };
  s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(a)); }); }).listen(18547, '127.0.0.1');
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.route('https://sepolia.base.org/**', (r) => r.abort());
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await accountPage(p, 'Wallet');
await (await walletBtn(p, 'Create a wallet on this device')).click();
await p.locator('.wallet-card').waitFor();
if (await p.getByRole('button', { name: 'Skip for now' }).count()) await p.getByRole('button', { name: 'Skip for now' }).click();
await p.getByRole('button', { name: 'Buy credits' }).click(); await p.locator('.cr-tile').first().click(); /* APP-look: a pack's tile opens its page */
await p.getByText(/Pays from/).waitFor();
await p.locator('.packs button').first().click();
await p.getByText("Your wallet does not hold enough test USDC on Base Sepolia for this pack. Nothing was paid. Free test USDC comes from Circle's faucet (faucet.circle.com, pick Base Sepolia); then buy again.").waitFor({ timeout: 120000 });
assert.equal(await p.getByText(/invalid_exact_evm/).count(), 0, 'no code word on screen');
assert.equal(verifies, 1);
assert.deepEqual(errors, []);
await b.close(); fac.close();
console.log(JSON.stringify({ ok: true, browser: browserName, said: 'plain sentence with faucet, nothing paid' }));
