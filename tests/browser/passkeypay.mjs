// P4e in the browser: a passkey account (Chromium virtual P-256 authenticator) pays for credits with test USDC.
// Runs against a LOCAL ANVIL FORK of Base Sepolia; nothing reaches the real network. The demo gateway gets anvil's
// public dev key #0 as its "testnet key" (a well-known test key, never r0's), and reads and settles on the fork:
//   anvil --fork-url https://sepolia.base.org --host 127.0.0.1 --port 18546 --silent &
//   mkdir -p /tmp/r0t-sec-14174 && printf 'TESTNET_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80\nTESTNET_ADDRESS=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\n' > /tmp/r0t-sec-14174/testnet.env
//   R0_BASE_RPC=http://127.0.0.1:18546 R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18546 R0_PV_PORT=14174 R0_GW_PORT=18788 bash scripts/demo-stack.sh start
// usage: node tests/browser/passkeypay.mjs <app url on localhost> <out dir> <fork rpc>
// Checks: Account > Create with a passkey shows the real counterfactual address; after test USDC lands on the fork,
// Buy credits asks the passkey once, the account is deployed by the gateway on that first payment (the user has no
// ETH), 0.10 USDC moves to the gateway's address, 100 credits are added; a second purchase works from the deployed
// account. The browser never talks to a node itself.
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { createPublicClient, http, parseAbi, keccak256, encodeAbiParameters, toHex } from 'viem';
import { baseSepolia } from 'viem/chains';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const [url = 'http://localhost:14174/', out = '/tmp/r0-passkeypay', rpc = 'http://127.0.0.1:18546'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const PAYTO = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const pub = createPublicClient({ chain: baseSepolia, transport: http(rpc) });
if ((await pub.getChainId()) !== 84532) { console.log('FAIL not a Base Sepolia fork'); process.exit(1); }
const usdc = (a) => pub.readContract({ address: USDC, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [a] });

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await p.screenshot({ path: `${out}/fail.png`, caret: 'initial' }).catch(() => {}); await b.close(); process.exit(1); };
const cdp = await ctx.newCDPSession(p);
await cdp.send('WebAuthn.enable');
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
const direct = [];
p.on('request', (r) => { const u = new URL(r.url()); if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.port === '18546') direct.push(r.url()); });

await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Start with a device key/).first().click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const openAccount = async () => { const m = p.getByRole('button', { name: 'Menu', exact: true }); await m.waitFor(); /* APP-look: phone size; the bar comes after the demo line */ if (await m.isVisible()) await m.click(); await accountPage(p, 'Wallet'); /* APP-look screens2: Account > Wallet is a page */ };
await openAccount();
await (await walletBtn(p, 'Create with a passkey')).click();
await p.getByText(/Passkey account created/).waitFor({ timeout: 30000 });
const card = await p.locator('.wallet-card').innerText();
const address = card.match(/0x[0-9a-fA-F]{40}/)?.[0];
if (!address) await fail('no address on the card: ' + card);
if (await pub.getCode({ address })) await fail('account exists before paying');
// APP-look screens2: what the wallet is stands one tap deeper (Wallet > About this wallet)
await p.getByRole('dialog').last().locator('.srow').filter({ hasText: /^\s*About this wallet/ }).click();
const about = await p.getByRole('dialog').last().innerText();
if (!/Your passkey confirms each payment/.test(about)) await fail('about text: ' + about.slice(0, 300));
await p.getByRole('dialog').last().getByRole('button', { name: 'Back', exact: true }).click();

// 1 test USDC for the account, on the fork only (find FiatToken's balance mapping slot)
let slot = -1;
for (let s = 0; s < 20 && slot < 0; s++) {
  const key = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [address, BigInt(s)]));
  await pub.request({ method: 'anvil_setStorageAt', params: [USDC, key, toHex(1_000_000n, { size: 32 })] });
  if ((await usdc(address)) === 1_000_000n) slot = s; else await pub.request({ method: 'anvil_setStorageAt', params: [USDC, key, toHex(0n, { size: 32 })] });
}
if (slot < 0) await fail('could not give test USDC on the fork');
await p.keyboard.press('Escape');

const rounds = [];
for (const round of ['first (deploys the account)', 'second (deployed account)']) {
  const before = { user: await usdc(address), r0: await usdc(PAYTO) };
  const credsBefore = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials[0]?.signCount ?? 0;
  await openAccount();
  await p.getByRole('button', { name: 'Buy credits' }).click(); await p.locator('.cr-tile').first().click(); /* APP-look: a pack's tile opens its page */
  await p.getByText(/Pays from/).waitFor();
  if (!(await p.getByText(/\(passkey account\)/).count())) await fail('credits does not name the passkey account');
  await p.locator('.packs button').first().click();
  // the purchase message under the packs: progress lines until the result
  const res = p.locator('.packs + p.small');
  await p.waitForFunction(() => { const e = document.querySelector('.packs + p.small'); const t = e?.textContent ?? ''; return t && !/^(Preparing|Signing|Confirm|Approve|Settling)/.test(t); }, null, { timeout: 120000 }).catch(() => fail(`${round}: no result`));
  const msg = await res.innerText();
  if (!/Added 100 credits/.test(msg)) await fail(`${round}: ${msg}`);
  const after = { user: await usdc(address), r0: await usdc(PAYTO) };
  if (before.user - after.user !== 100_000n || after.r0 - before.r0 !== 100_000n) await fail(`${round}: balances ${before.user}->${after.user}`);
  if (!(await pub.getCode({ address }))) await fail(`${round}: account not deployed`);
  const signs = ((await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials[0]?.signCount ?? 0) - credsBefore;
  rounds.push({ round, msg: msg.slice(0, 60), passkeySignatures: signs });
  if (round.startsWith('first')) await p.screenshot({ path: `${out}/credits-passkey-paid-mobile.png`, caret: 'initial' });
  await p.keyboard.press('Escape');
}
if (errors.length) await fail('page errors');
if (direct.length) await fail('the browser called a node directly: ' + direct);
console.log(JSON.stringify({ ok: true, address, rounds }));
await b.close();
