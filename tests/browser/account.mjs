// P4 (demo stack): Account screen. Create a payment wallet in the browser (no wallet extension present), see it is
// not backed up, show its key under Advanced (it matches the address), remove it, import a key under Advanced, and buy
// credits with it: the gateway's own x402 route (with a fake facilitator on 127.0.0.1:18547 that records the payment instead of settling: start the stack with
// R0_X402_FACILITATOR=http://127.0.0.1:18547 R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545)
// gets an EIP-3009 authorization that verifies for the wallet's address. Nothing reaches a real facilitator or chain.
// usage: node tests/browser/account.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { privateKeyToAccount, mnemonicToAccount } from 'viem/accounts';
import { verifyTypedData } from 'viem';
import { decodePaymentSignatureHeader } from '@x402/core/http';
import { createServer } from 'node:http';
import { acctItem, walletBtn } from './_acct.mjs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-account'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const captured = [];
const fac = {
  async getSupported() { return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} }; },
  async verify(payload) { captured.push(payload); return { isValid: false, invalidReason: 'r0 test: payment captured, not settled' }; },
  async settle() { return { success: false }; },
};
// U-buyrelay: the purchase is sealed, so the test cannot stand in for the gateway; it stands in for the facilitator.
const facServer = createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', async () => {
  const b = d ? JSON.parse(d) : {}, a = q.url.endsWith('/supported') ? await fac.getSupported() : q.url.endsWith('/verify') ? await fac.verify(b.paymentPayload) : await fac.settle();
  s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(a)); }); }).listen(18547, '127.0.0.1');

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: Number(process.env.R0_W || 390), height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
const outside = [];
p.on('request', (r) => { const u = new URL(r.url()); if (u.hostname !== '127.0.0.1' && u.host !== new URL(url).host) outside.push(u.origin); }); // the app's own origin (127.0.0.1 or localhost) is not outside
const directBuys = []; p.on('request', (r) => { if (r.url().includes('/credits/buy')) directBuys.push(r.url()); });
const PAY_TO = (await (await fetch(new URL('/api/config', url))).json()).payTo;
// The public RPC is never needed to sign; block it so the test stays offline (and notice if it is called).
const rpc = [];
await p.route('https://sepolia.base.org/**', (route) => { rpc.push(route.request().postData()); route.abort(); });
// W3: the balance is read by the demo gateway (R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545) from this fake node: 2.5 USDC.
const nodeCalls = [];
const node = (await import('node:http')).createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', () => { const body = JSON.parse(d); nodeCalls.push(...body.map((c) => c.method)); s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(body.map((c) => ({ jsonrpc: '2.0', id: c.id, result: '0x' + (2_500_000).toString(16).padStart(64, '0') })))); }); }).listen(18545, '127.0.0.1');

await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const r = {};
// APP-look screens2: Account shows rows (Lock, Wallet, Advanced); each opens its page in the same sheet with Back.
const dlg = () => p.getByRole('dialog').last();
const toRoot = async () => { for (let i = 0; i < 4; i++) { const back = dlg().getByRole('button', { name: 'Back', exact: true }); if (!(await back.count())) return; await back.click(); await p.waitForTimeout(150); } };
const row = async (name) => { await dlg().locator('.srow').filter({ hasText: new RegExp('^\\s*' + name) }).first().click(); await dlg().getByRole('heading', { name, exact: true }).waitFor(); };
const walletPage = async () => { await toRoot(); await row('Wallet'); };
const advanced = async () => { await toRoot(); await row('Advanced'); };
const createLocal = async () => { await walletPage(); await (await walletBtn(p, 'Create a wallet on this device')).click(); await p.locator('.wallet-card').waitFor(); };
const noWallet = () => dlg().locator('.srow').filter({ hasText: /^\s*For credits only/ }).waitFor();
// type into Import and wait until its button takes it (a fill just as the page renders can be lost, seen once in WebKit)
const typeImport = async (t) => { const btn = p.getByRole('button', { name: 'Import' }); for (let i = 0; i < 4; i++) { await p.locator('#import-key').fill(t); if (await btn.isEnabled()) return; await p.waitForTimeout(250); } };
const openAccount = async () => { await p.getByRole('button', { name: 'Menu', exact: true }).click(); await acctItem(p, 'Account'); };
await openAccount();
await row('Lock'); await p.getByText('Locked with a key kept on this device').waitFor({ timeout: 10000 }); await toRoot();
await p.screenshot({ path: `${out}/account-empty-mobile.png`, caret: 'initial' });
// P4c: the servers line links to the docs section
const keep = p.locator('.keep-line');
if (!/What r0's servers keep about you: nothing/.test(await keep.innerText())) await fail('no servers line');
if ((await keep.locator('a').getAttribute('href')) !== 'https://docs.r0.computer/how-it-works.html#what-r0-s-servers-keep-about-you') await fail('servers line link');
await walletPage();
if (!(await (await walletBtn(p, 'Connect browser wallet')).isDisabled())) await fail('connect enabled without a browser wallet');
const readPhrase = async () => { await p.locator('ol.phrase li').first().waitFor({ timeout: 10000 }); return (await p.locator('ol.phrase li').allInnerTexts()).map((x) => x.trim()); };

// 1. Create
await createLocal();
const created = (await p.locator('.wallet-card .mono').first().innerText()).trim();
if (!/^0x[0-9a-fA-F]{40}$/.test(created)) await fail('address ' + created);
// P4c: the recovery phrase is shown once and derives the created address
const words = await readPhrase();
if (words.length !== 12) await fail('phrase words ' + words.length);
if (mnemonicToAccount(words.join(' ')).address !== created) await fail('phrase does not derive the address');
if (/Not backed up/.test(await p.locator('.wallet-card').innerText())) await fail('backup warning while the phrase is shown');
await p.getByRole('button', { name: 'Check test USDC balance' }).click();
await p.getByText(/Balance: 2\.50 test USDC/).waitFor({ timeout: 15000 }).catch(() => fail('balance not shown'));
if (nodeCalls.join() !== 'eth_call') await fail('node calls ' + nodeCalls);
r.balance = 'via relay';
await p.screenshot({ path: `${out}/account-phrase-mobile.png`, caret: 'initial', fullPage: true });
await p.getByRole('button', { name: 'Skip for now' }).click();
if (await p.locator('ol.phrase').count()) await fail('phrase still shown after skip');
if (!/Not backed up/.test(await p.locator('.wallet-card').innerText())) await fail('no backup warning');
if (await p.evaluate((w) => document.body.innerText.includes(w), words.join(' '))) await fail('phrase still in the page');
await p.screenshot({ path: `${out}/account-created-mobile.png`, caret: 'initial' });
// W-wallet-qr: the QR button shows the address as a code made on the device; it is the same code r0's encoder makes
// for that address (the encoder itself is read back by an independent reader in packages/app/test/qr.test.ts).
{
  const { encodeQr, qrPath } = await import('../../packages/app/src/lib/qr.ts');
  const qrBtn = p.getByRole('button', { name: 'QR', exact: true });
  await qrBtn.click();
  await p.locator('.wallet-qr svg').waitFor();
  if ((await p.getByRole('button', { name: 'Hide QR' }).getAttribute('aria-expanded')) !== 'true') await fail('QR button not expanded');
  const d = await p.locator('.wallet-qr path').getAttribute('d');
  if (d !== qrPath(encodeQr(created), 4)) await fail('QR path is not the code of the wallet address');
  if (!(await p.locator('.wallet-qr svg').getAttribute('aria-label')).includes(created)) await fail('QR label lacks the address');
  const box = await p.locator('.wallet-qr svg').boundingBox();
  if (!box || box.width < 150 || box.x < 0 || box.x + box.width > 390) await fail(`QR box ${JSON.stringify(box)}`);
  const fills = await p.evaluate(() => ['.qr-light', '.qr-dark'].map((s) => getComputedStyle(document.querySelector(`.wallet-qr ${s}`)).fill));
  if (fills[0] !== 'rgb(255, 255, 255)' || fills[1] !== 'rgb(0, 0, 0)') await fail(`QR colours ${fills}`);
  await p.locator('.wallet-qr').scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/account-wallet-qr-mobile.png`, caret: 'initial' });
  await p.getByRole('button', { name: 'Hide QR' }).click();
  if (await p.locator('.wallet-qr').count()) await fail('QR still shown after Hide');
}
// 2. Advanced: show key, it belongs to the address; warning goes away
await advanced();
await p.getByRole('button', { name: 'Show private key' }).click();
const key = (await p.locator('.key-box code').innerText()).trim();
if (privateKeyToAccount(key).address !== created) await fail('shown key does not match the address');
await p.screenshot({ path: `${out}/account-key-shown-mobile.png`, caret: 'initial' });
await p.getByRole('button', { name: 'Hide' }).click();
await walletPage();
if (/Not backed up/.test(await p.locator('.wallet-card').innerText())) await fail('backup warning stays after export');
// The key must not be readable from storage outside the vault.
const plainHit = await p.evaluate((k) => JSON.stringify({ ...localStorage }).includes(k.slice(2)), key);
if (plainHit) await fail('key in localStorage');
// 3. Remove (with confirmation), then import a key
await p.getByRole('button', { name: 'Remove wallet from this device' }).click();
await p.getByRole('button', { name: 'Remove', exact: true }).click();
await noWallet();
// P4c: create again and pass the backup check (a wrong word first)
await createLocal();
const words2 = await readPhrase();
await p.getByRole('button', { name: 'I wrote them down' }).click();
const labels = p.locator('.phrase-check');
if ((await labels.count()) !== 3) await fail('check asks ' + (await labels.count()) + ' words');
const pos = [];
for (let i = 0; i < 3; i++) pos.push(Number((await labels.nth(i).innerText()).match(/Word (\d+)/)[1]));
for (let i = 0; i < 3; i++) await labels.nth(i).locator('input').fill(i === 1 ? 'wrong' : words2[pos[i] - 1]);
await p.getByRole('button', { name: 'Check', exact: true }).click();
await p.getByText(/Those words do not match/).waitFor();
await labels.nth(1).locator('input').fill(' ' + words2[pos[1] - 1].toUpperCase() + ' ');
await p.screenshot({ path: `${out}/account-phrase-check-mobile.png`, caret: 'initial', fullPage: true });
await p.getByRole('button', { name: 'Check', exact: true }).click();
await p.getByText(/Backup checked/).waitFor();
const card2 = await p.locator('.wallet-card').innerText();
if (/Not backed up/.test(card2) || !/Backed up with its recovery phrase/.test(card2)) await fail('backup state after check');
if (await p.locator('.phrase-box').count()) await fail('phrase box after check');
r.phraseChecked = pos;
await p.getByRole('button', { name: 'Remove wallet from this device' }).click();
await p.getByRole('button', { name: 'Remove', exact: true }).click();
await noWallet();
// NIGHT-2w: a wallet never backed up: Remove says so and waits for the tick; "Show its private key first" saves it
await createLocal();
await p.getByRole('button', { name: 'Skip for now' }).click();
await p.getByRole('button', { name: 'Remove wallet from this device' }).click();
await p.getByText(/This wallet was never backed up.*Removing it loses it and anything in it for good/).waitFor();
const rm = p.getByRole('button', { name: 'Remove', exact: true });
if (!(await rm.isDisabled())) await fail('Remove enabled before the tick');
await p.getByRole('button', { name: 'Show its private key first' }).click();
await p.locator('.key-box code').waitFor();
await p.getByRole('button', { name: 'Hide' }).click();
await p.getByRole('button', { name: 'Remove wallet from this device' }).click();
if (await p.getByText(/never backed up/).count()) await fail('still "never backed up" after the key was shown');
await rm.click();
await noWallet();
await createLocal();
await p.getByRole('button', { name: 'Skip for now' }).click();
await p.getByRole('button', { name: 'Remove wallet from this device' }).click();
await p.getByLabel(/I understand that this wallet/).check();
await rm.click();
await noWallet();
// P4c: import a recovery phrase (the well-known public test phrase)
await advanced();
await typeImport('test test test test test test test test test test test test');
await p.getByRole('button', { name: 'Import' }).click();
await p.getByText(/together they do not form a valid phrase/).waitFor();
await typeImport('test test test test test test test test test test test junk');
await p.getByRole('button', { name: 'Import' }).click();
await p.getByText(/Wallet imported/).waitFor();
await walletPage();
if ((await p.locator('.wallet-card .mono').first().innerText()).trim() !== '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266') await fail('phrase import address');
await advanced();
const IMPORT = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'; // a well-known public test key
const IMPORT_ADDR = privateKeyToAccount(IMPORT).address;
await typeImport('not a key');
await p.getByRole('button', { name: 'Import' }).click();
await p.getByText(/64 hexadecimal characters/).waitFor();
// NIGHT-2q: an address is named as one; the key pasted from a password manager (quoted, labelled) imports
await typeImport(IMPORT_ADDR);
await p.getByRole('button', { name: 'Import' }).click();
await p.getByText(/This is a wallet address \(40 characters after 0x\), not its private key/).waitFor();
await typeImport(`Private key: "${IMPORT}"`);
await p.getByRole('button', { name: 'Import' }).click();
await p.getByText(/Wallet imported/).waitFor();
await walletPage();
await p.waitForFunction((a) => document.querySelector('.wallet-card .mono')?.textContent?.trim() === a, IMPORT_ADDR, { timeout: 5000 }).catch(() => {});
if ((await p.locator('.wallet-card .mono').first().innerText()).trim() !== IMPORT_ADDR) await fail('imported address');
r.imported = IMPORT_ADDR;
// 4. Credits: pays from the wallet, signs without any wallet extension
await p.getByRole('button', { name: 'Buy credits' }).click(); await p.locator('.cr-tile').first().click(); /* APP-look: a pack's tile opens its page */
await p.getByText(/Pays from/).waitFor();
if (!(await p.getByText(`${IMPORT_ADDR.slice(0, 6)}…${IMPORT_ADDR.slice(-4)}`).count())) await fail('credits does not name the wallet');
await p.screenshot({ path: `${out}/credits-pays-from-mobile.png`, caret: 'initial' });
await p.locator('.packs button').first().click();
await p.getByText(/payment captured, not settled/).waitFor({ timeout: 120000 });
if (captured.length !== 1) await fail('captured ' + captured.length);
if (directBuys.length) await fail('the purchase went to the gateway directly: ' + directBuys);
const auth = captured[0].payload.authorization, sig = captured[0].payload.signature;
const req = captured[0].accepted;
const okSig = await verifyTypedData({
  address: IMPORT_ADDR, signature: sig, primaryType: 'TransferWithAuthorization',
  domain: { name: req.extra.name, version: req.extra.version, chainId: 84532, verifyingContract: req.asset },
  types: { TransferWithAuthorization: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] },
  message: { from: auth.from, to: auth.to, value: BigInt(auth.value), validAfter: BigInt(auth.validAfter), validBefore: BigInt(auth.validBefore), nonce: auth.nonce },
});
if (!okSig || auth.from.toLowerCase() !== IMPORT_ADDR.toLowerCase() || auth.to.toLowerCase() !== PAY_TO.toLowerCase()) await fail('authorization ' + JSON.stringify(auth));
r.signature = 'verifies';
node.close(); facServer.close();
r.rpcCalls = rpc.length;
r.outsideOrigins = [...new Set(outside)];
if (r.outsideOrigins.length) await fail('unexpected origins ' + r.outsideOrigins); // W3: no RPC origin either
if ((await p.locator('body').innerText()).includes('most likely a browser')) await fail('page watch false alarm');
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, ...r }));
await b.close();
