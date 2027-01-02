// X6 in the browser: Coinbase Wallet pays for credits with test USDC, in two places:
//  A. a normal browser: Account > Connect Coinbase Wallet opens the wallet's own window (here a stand-in, _mockwallet.mjs);
//  B. Coinbase Wallet's in-app browser: the wallet is handed to the page (window.ethereum), and like in a phone's web
//     view there are no passkeys, no service worker and no new windows.
// Both sign with a real smart account (contracts v1.1, owner key made here), so the gateway verifies, deploys and
// settles for real on a LOCAL ANVIL FORK of Base Sepolia. Start the fork and the stack as in passkeypay.mjs.
// usage: [R0_BROWSER=webkit] node tests/browser/basewallet.mjs <app url on localhost> <out dir> <fork rpc>
import { chromium, browserName } from './_browser.mjs';
import { WALLET_HTML } from './_mockwallet.mjs';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createPublicClient, http, parseAbi, keccak256, encodeAbiParameters, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { toCoinbaseSmartAccount } from 'viem/account-abstraction';
import { baseSepolia } from 'viem/chains';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const [url = 'http://localhost:14174/', out = '/tmp/r0-basewallet', rpc = 'http://127.0.0.1:18546'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
assert.equal(await pub.getChainId(), 84532);
const usdc = (a) => pub.readContract({ address: USDC, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [a] });
async function account() {
  const sa = await toCoinbaseSmartAccount({ client: pub, owners: [privateKeyToAccount(generatePrivateKey())], version: '1.1' });
  const address = await sa.getAddress();
  for (let s = 0; s < 20; s++) { // FiatToken's balance mapping: find the slot, give 1 test USDC on the fork
    const key = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [address, BigInt(s)]));
    const old = await pub.getStorageAt({ address: USDC, slot: key });
    await pub.request({ method: 'anvil_setStorageAt', params: [USDC, key, toHex(1_000_000n, { size: 32 })] });
    if ((await usdc(address)) === 1_000_000n) return { sa, address };
    await pub.request({ method: 'anvil_setStorageAt', params: [USDC, key, old] });
  }
  throw new Error('no balance slot');
}
/** Signs the typed data after checking it is exactly the payment the user saw. */
const signer = (a, seen) => (action) => sign(a, seen, action).catch((e) => { errors.push('mock wallet: ' + String(e?.message ?? e).slice(0, 400)); throw e; });
async function sign({ sa, address }, seen, action) {
  const { method, params } = JSON.parse(action);
  assert.equal(method, 'eth_signTypedData_v4'); assert.equal(params[0].toLowerCase(), address.toLowerCase());
  const t = JSON.parse(params[1]);
  assert.equal(t.primaryType, 'TransferWithAuthorization'); assert.equal(String(t.message.value), '100000');
  assert.equal(Number(t.domain.chainId), 84532); assert.equal(t.domain.verifyingContract.toLowerCase(), USDC.toLowerCase());
  seen.push(method);
  const { EIP712Domain, ...types } = t.types;
  return sa.signTypedData({ ...t, types, domain: { ...t.domain, chainId: Number(t.domain.chainId) }, message: { ...t.message, value: BigInt(t.message.value), validAfter: BigInt(t.message.validAfter), validBefore: BigInt(t.message.validBefore) } });
}
const b = await chromium.launch(); const r = { browser: browserName };
const ctxOf = () => b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
async function start(ctx) {
  const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url); await p.getByText('Skip intro').click(); return p;
}
const ready = (p) => p.getByText(/Demo mode: not private/).first().waitFor({ timeout: 40000 });
const openAccount = async (p) => { await p.getByRole('button', { name: 'Menu', exact: true }).click(); await accountPage(p, 'Wallet'); /* APP-look screens2: Account > Wallet is a page */ };
const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
const shot = (p, n) => p.screenshot({ path: `${out}/${n}.png`, caret: 'initial' });
const result = async (p) => {
  await p.waitForFunction(() => { const t = document.querySelector('.packs + p.small')?.textContent ?? ''; return t && !/^(Preparing|Signing|Confirm|Approve|Settling)/.test(t); }, null, { timeout: 40000 });
  return p.locator('.packs + p.small').innerText();
};

async function windowWallet() {
  const acct = await account(), log = [], signed = []; let mode = 'approve';
  const ctx = await ctxOf();
  await ctx.route('https://keys.coinbase.com/**', (route) => { log.push({ url: route.request().url() }); return route.fulfill({ contentType: 'text/html', body: WALLET_HTML(acct.address, mode) }); });
  await ctx.exposeFunction('walletLog', (x) => { log.push(JSON.parse(x)); });
  await ctx.exposeFunction('walletSign', signer(acct, signed));
  const p = await start(ctx);
  await p.getByText('Start without a lock').first().click(); await ready(p); await openAccount(p); await shot(p, 'a1-account');
  const connect = (await walletBtn(p, 'Connect Coinbase Wallet'));
  mode = 'decline'; await connect.click(); await p.getByText(/You declined the request in Coinbase Wallet/).waitFor({ timeout: 15000 });
  mode = 'approve'; await connect.click(); await p.getByText('Coinbase Wallet connected.').waitFor({ timeout: 15000 });
  assert.ok((await p.locator('.wallet-card').innerText()).includes(acct.address));
  assert.equal(ctx.pages().length, 1, 'the wallet window stayed open');
  // the wallet learns the origin only, never the screen; nothing about it is kept outside the encrypted vault
  const hello = log.find((x) => x.hello).hello;
  assert.equal(hello.location, new URL(url).origin + '/'); assert.equal(hello.preference.telemetry, false);
  assert.equal(await p.evaluate((a) => JSON.stringify({ ...localStorage, ...sessionStorage }).toLowerCase().includes(a), acct.address.toLowerCase()), false);
  // after a reload the wallet is remembered, and paying asks for one click and one approval
  await p.reload(); await ready(p); await openAccount(p);
  for (const round of [1, 2]) {
    if (round === 2) { await p.keyboard.press('Escape'); await openAccount(p); }
    await p.getByRole('button', { name: 'Buy credits' }).click(); await p.locator('.cr-tile').first().click(); /* APP-look: a pack's tile opens its page */ await p.getByText(/\(Coinbase Wallet\)/).waitFor();
    await p.locator('.packs button').first().click();
    const ask = p.locator('dialog.wallet-ask'); await ask.waitFor({ timeout: 60000 });
    assert.equal(signed.length, round === 1 ? 0 : 1, 'signed before the user confirmed');
    if (round === 1) { // cancelling signs nothing
      await shot(p, 'a2-ask'); assert.equal(await wide(p), false);
      await ask.getByRole('button', { name: 'Cancel' }).click(); assert.match(await result(p), /Cancelled\. Nothing was signed/); assert.equal(signed.length, 0);
      await p.locator('.packs button').first().click(); await ask.waitFor({ timeout: 60000 });
    }
    const before = await usdc(acct.address);
    await ask.getByRole('button', { name: 'Open Coinbase Wallet' }).click();
    await p.waitForFunction(() => !document.querySelector('dialog.wallet-ask'));
    await p.getByText(/Added 100 credits/).first().waitFor({ timeout: 40000 }).catch(async () => assert.fail(await p.locator('.packs + p.small').innerText()));
    assert.equal(before - (await usdc(acct.address)), 100_000n); assert.equal(signed.length, round);
  }
  assert.ok(log.filter((x) => x.action).every((x) => x.chainId === 84532 && ['wallet_connect', 'eth_signTypedData_v4'].includes(x.action.method)));
  // r0 is wiped from another tab while the question is open: it goes away with the rest and nothing is signed
  await p.locator('.packs button').first().click(); await p.locator('dialog.wallet-ask').waitFor({ timeout: 60000 });
  await p.evaluate(() => { const c = new BroadcastChannel('r0-panic'); c.postMessage({ t: 'panic', from: 'test' }); c.close(); });
  await p.getByText('Erased.').waitFor({ timeout: 10000 });
  assert.equal(await p.locator('dialog.wallet-ask').count(), 0, 'the payment question stayed over the erased screen'); assert.equal(signed.length, 2);
  r.window = 'connect, decline, cancel, 2 payments settled on the fork, question removed by a wipe'; await ctx.close();
}

async function inApp() {
  const acct = await account(), signed = [], asked = [];
  const ctx = await ctxOf();
  await ctx.exposeFunction('walletSign', signer(acct, signed)); await ctx.exposeFunction('walletAsked', (m) => { asked.push(m); });
  await ctx.addInitScript((address) => {
    window.ethereum = { isCoinbaseWallet: true, isCoinbaseBrowser: true, request: async (q) => {
      await window.walletAsked(q.method);
      if (q.method === 'eth_requestAccounts' || q.method === 'eth_accounts') return [address];
      if (q.method === 'eth_chainId') return '0x14a34';
      if (q.method === 'wallet_switchEthereumChain') return null;
      if (q.method === 'personal_sign') return '0x' + Array.from(crypto.getRandomValues(new Uint8Array(640)), (x) => x.toString(16).padStart(2, '0')).join('');
      if (q.method === 'eth_signTypedData_v4') return window.walletSign(JSON.stringify(q));
      throw Object.assign(new Error('unsupported ' + q.method), { code: 4200 });
    } };
    delete window.PublicKeyCredential; delete Navigator.prototype.serviceWorker; window.open = () => null;
  }, acct.address);
  const p = await start(ctx);
  await p.getByText(/You are in Coinbase Wallet's browser/).waitFor(); assert.equal(await wide(p), false); await shot(p, 'b1-setup');
  await p.getByRole('button', { name: 'Other ways' }).click(); await p.getByRole('button', { name: 'Use a wallet signature' }).click();
  await p.getByText(/This wallet is a smart account/).waitFor(); assert.equal(asked.filter((m) => m === 'personal_sign').length, 1);
  await p.getByRole('button', { name: /Start without a lock/ }).click(); await ready(p);
  // the enclave check and the encrypted request work without a service worker or passkeys
  await p.locator('textarea').fill('hello from the wallet browser'); await p.locator('.send').click();
  await p.locator('.msg.assistant').first().getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  assert.equal(await wide(p), false); await shot(p, 'b2-answer');
  await openAccount(p); await (await walletBtn(p, 'Connect Coinbase Wallet')).waitFor(); assert.equal(await (await walletBtn(p, 'Connect Coinbase Wallet')).count(), 1);
  await shot(p, 'b3-account');
  await (await walletBtn(p, 'Connect Coinbase Wallet')).click(); await p.getByText('Browser wallet connected.').waitFor();
  await p.getByRole('button', { name: 'Buy credits' }).click(); await p.locator('.cr-tile').first().click(); /* APP-look: a pack's tile opens its page */ await p.getByText(/Pays from/).waitFor();
  const before = await usdc(acct.address);
  await p.locator('.packs button').first().click();
  assert.match(await result(p), /Added 100 credits/); assert.equal(before - (await usdc(acct.address)), 100_000n); assert.equal(signed.length, 1);
  await shot(p, 'b4-paid'); assert.equal(await wide(p), false);
  assert.ok(!asked.some((m) => /sendTransaction|sendCalls/.test(m)), String(asked));
  r.inApp = 'smart-account lock refused after 1 prompt, answer, 1 payment settled on the fork'; await ctx.close();
}
const done = await Promise.allSettled([windowWallet(), inApp()]); await b.close();
const bad = done.filter((x) => x.status === 'rejected').map((x) => String(x.reason?.stack ?? x.reason).slice(0, 900));
console.log(JSON.stringify({ ok: !bad.length && !errors.length, ...r, bad, errors }, null, 1)); process.exit(bad.length || errors.length ? 1 : 0);
