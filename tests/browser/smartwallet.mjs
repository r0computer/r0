// P4d (demo stack, on localhost so WebAuthn accepts the origin; a virtual P-256 authenticator): Account > Create with a
// passkey makes a passkey and asks the smart-account factory on Base Sepolia (faked here) for the account address with
// one eth_call that carries the passkey's public key. The card shows that address and how paying works (P4e); this demo
// gateway has no testnet key, so Buy credits says it cannot take passkey payments, before any request to r0
// (paying for real: tests/browser/passkeypay.mjs). Removing it brings back the create buttons.
// W3: that read goes through r0's relay: the demo gateway must point Base Sepolia at this test's fake node, and the
// browser must never call a node itself:
//   R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// usage: node tests/browser/smartwallet.mjs <app url on localhost> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { toFunctionSelector } from 'viem';
import http from 'node:http';
import { accountPage, walletBtn } from './_acct.mjs';
const [url = 'http://localhost:14173/', out = '/tmp/r0-smartwallet'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const FACTORY = '0xba5ed110efdba3d005bfc882d75358acbbb85842';
const SEL = toFunctionSelector('getAddress(bytes[],uint256)');
const SMART = '0x' + 'ab'.repeat(20);

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
const cdp = await ctx.newCDPSession(p);
await cdp.send('WebAuthn.enable');
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });

const calls = [];
const one = (q) => {
  calls.push(q);
  if (q.method === 'eth_chainId') return { jsonrpc: '2.0', id: q.id, result: '0x14a34' };
  if (q.method === 'eth_call' && q.params?.[0]?.to?.toLowerCase() === FACTORY && q.params[0].data?.startsWith(SEL)) return { jsonrpc: '2.0', id: q.id, result: '0x' + SMART.slice(2).padStart(64, '0') };
  return { jsonrpc: '2.0', id: q.id, error: { code: -32601, message: 'not in this test' } };
};
// Fake Base Sepolia node, asked by the demo gateway (never by the browser).
const node = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { const body = JSON.parse(b || '{}'); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body))); }); }).listen(18545, '127.0.0.1');
const direct = [];
p.on('request', (r) => { const u = new URL(r.url()); if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.port === '18545' || u.pathname.includes('/chain/')) direct.push(r.url()); });
const buys = [];
p.on('request', (r) => { if (/\/credits\/buy/.test(r.url())) buys.push(r.url()); });

await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Start with a device key/).first().click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const openAccount = async () => { const m = p.getByRole('button', { name: 'Menu', exact: true }); await m.waitFor(); /* APP-look: phone size; the bar comes after the demo line */ if (await m.isVisible()) await m.click(); await accountPage(p, 'Wallet'); /* APP-look screens2: Account > Wallet is a page */ };
await openAccount();
await (await walletBtn(p, 'Create with a passkey')).click();
await p.getByText(/Passkey account created/).waitFor({ timeout: 20000 });
const card = await p.locator('.wallet-card').innerText();
if (!card.toLowerCase().includes(SMART.slice(2))) await fail('address not shown: ' + card);
// APP-look screens2: what the wallet is stands one tap deeper (Wallet > About this wallet)
await p.getByRole('dialog').last().locator('.srow').filter({ hasText: /^\s*About this wallet/ }).click();
const about = await p.getByRole('dialog').last().innerText();
if (!/owned by a passkey/.test(about) || !/Your passkey confirms each payment/.test(about)) await fail('about text: ' + about.slice(0, 300));
await p.getByRole('dialog').last().getByRole('button', { name: 'Back', exact: true }).click();
const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
if (credentials.length !== 1) await fail('credentials ' + credentials.length);
const call = calls.find((c) => c.method === 'eth_call');
if (!call) await fail('no factory call');
// The owner encoded in the call is the passkey's 64-byte public key (x || y): two 32-byte words follow each other.
if (!/[0-9a-f]{128}/.test(call.params[0].data.slice(10))) await fail('no public key in the call');
await p.screenshot({ path: `${out}/account-passkey-mobile.png`, caret: 'initial', fullPage: true });
// Persisted in the vault: still there after a reload.
await p.reload();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await openAccount();
await p.locator('.wallet-card').waitFor();
if (!(await p.locator('.wallet-card').innerText()).toLowerCase().includes(SMART.slice(2))) await fail('not kept after reload');
// Buying refuses before anything is sent.
await p.getByRole('button', { name: 'Buy credits' }).click();
await p.locator('.cr-tile').first().click(); // APP-look: a pack's tile opens its page (Pays from, the pack button)
await p.getByText(/Pays from/).waitFor();
if (!(await p.getByText(/\(passkey account\)/).count())) await fail('credits does not name the passkey account');
await p.locator('.packs button').first().click();
await p.getByText(/cannot take payments from a passkey account/).first().waitFor({ timeout: 20000 });
if (buys.length) await fail('buy request sent: ' + buys.length);
await p.screenshot({ path: `${out}/credits-passkey-off-mobile.png`, caret: 'initial' });
await p.keyboard.press('Escape');
await openAccount();
await p.getByRole('button', { name: 'Remove passkey account from this device' }).click();
await p.getByRole('button', { name: 'Remove', exact: true }).click();
await p.getByRole('dialog').last().locator('.srow').filter({ hasText: /^\s*For credits only/ }).waitFor(); // the page without a wallet
await (await walletBtn(p, 'Create with a passkey')).waitFor();
if (errors.length) await fail('page errors');
if (direct.length) await fail('the browser called a node or the chain route directly: ' + direct);
node.close();
console.log(JSON.stringify({ ok: true, address: SMART, rpcCalls: calls.map((c) => c.method), buyRequests: buys.length }));
await b.close();
