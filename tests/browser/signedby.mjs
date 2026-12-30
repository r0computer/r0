// NIGHT-2ae (demo stack): buying test credits from a phone wallet that signs with another account (the user switched
// accounts on the wallet's own signing screen). Before: the signature went to the payment service, which refused with
// a code word (invalid_exact_evm_signature) shown on screen. Now the device sees the other signer first, says which
// account signed and what to do, and sends nothing; a signature refusal from the service is one plain sentence too.
// A fake facilitator on 127.0.0.1:18549 answers; start the stack with
//   R0_X402_FACILITATOR=http://127.0.0.1:18549 bash scripts/demo-stack.sh start
// Usage: node tests/browser/signedby.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { privateKeyToAccount } from 'viem/accounts';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-signedby';
fs.mkdirSync(out, { recursive: true });
const me = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const other = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
let verifies = 0;
const fac = createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', () => {
  const a = q.url.endsWith('/supported') ? { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} }
    : q.url.endsWith('/verify') ? (verifies++, { isValid: false, invalidReason: 'invalid_exact_evm_signature' }) : { success: false };
  s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(a)); }); }).listen(18549, '127.0.0.1');
const b = await chromium.launch();
const errors = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName !== 'firefox', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  let signer = other;
  await ctx.exposeFunction('__signAs', async (json) => { const t = JSON.parse(json); delete t.types.EIP712Domain; return signer.signTypedData(t); });
  await ctx.addInitScript((addr) => {
    globalThis.__r0WalletWaitMs = 3000;
    const W = window.__wallet = { calls: [] };
    window.ethereum = { request: async ({ method, params }) => {
      W.calls.push(method);
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [addr];
      if (method === 'eth_chainId') return '0x14a34';
      if (method === 'wallet_switchEthereumChain') return null;
      if (method === 'eth_getCode') return '0x';
      if (method === 'eth_signTypedData_v4') return window.__signAs(params[1]);
      throw Object.assign(new Error('unsupported ' + method), { code: 4200 });
    } };
  }, me.address);
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.route('https://sepolia.base.org/**', (r) => r.abort());
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await accountPage(p, 'Wallet');
  await (await walletBtn(p, 'Connect browser wallet')).click();
  await p.locator('.wallet-card').getByText(me.address).waitFor();
  await p.keyboard.press('Escape');
  await acctItem(p, /^Credits/);
  // APP-look: a pack is a tile on Credits that opens its own page (the sheet's name becomes "N credits"); the buy button
  // ("N credits · X test USDC") and the answer stand on that page
  await p.getByRole('dialog', { name: 'Credits' }).locator('.cr-tile').first().click();
  const credits = p.getByRole('dialog').last();
  await credits.locator('.spage-buy').waitFor();
  const pack = credits.locator('.spage-buy').getByRole('button', { name: /test USDC$/ }).first();

  // 1. the wallet signs with another account: stopped here, nothing sent to the payment service
  await pack.click();
  const said = `Your wallet signed with another account (${other.address}), not ${me.address}. Switch the wallet back to ${me.address}, or tap "Use" for the other account in Account, then buy again. Nothing was paid.`;
  await credits.getByText(said).waitFor({ timeout: 120000 });
  assert.equal(verifies, 0, 'a signature from another account was sent');
  assert.ok((await p.evaluate(() => window.__wallet.calls)).includes('eth_signTypedData_v4'));
  assert.equal(await p.getByText(/invalid_exact_evm/).count(), 0);
  await credits.getByText(said).scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/signedby-other-${browserName}.png`, caret: 'initial' });

  // 2. the right account, but the service still refuses the signature: one plain sentence, no code word
  signer = me;
  await pack.and(p.locator(':enabled')).waitFor();
  await pack.click();
  await credits.getByText('The payment service could not match the signature to the paying account. If you switched accounts in the wallet while it asked, switch back to the account shown in Account. Nothing was paid: buy again.').waitFor({ timeout: 120000 });
  assert.equal(verifies, 1);
  assert.equal(await p.getByText(/invalid_exact_evm/).count(), 0, 'code word on screen');
  assert.deepEqual(errors, []);
} finally { await b.close(); fac.close(); }
console.log(JSON.stringify({ ok: true, browser: browserName, said: 'other signer stopped on the device; service signature refusal plain' }));
