// NIGHT-2p (demo stack with R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545): after Copy, the wallet's test USDC balance is
// read again when the page comes back; when it went up, "Test USDC arrived" shows and reading stops. Nothing is read
// while the page is hidden. Phone size. Usage: node tests/browser/fundswatch.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
let units = 2_500_000, reads = 0;
const node = createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', () => { const body = JSON.parse(d); reads += body.filter((c) => c.method === 'eth_call').length; s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(body.map((c) => ({ jsonrpc: '2.0', id: c.id, result: '0x' + units.toString(16).padStart(64, '0') })))); }); }).listen(18545, '127.0.0.1');
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: browserName === 'chromium' ? ['clipboard-read', 'clipboard-write'] : [], extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor();
await p.getByRole('button', { name: 'Menu', exact: true }).click(); await accountPage(p, 'Wallet'); // APP-look screens2: Account > Wallet is a page
await (await walletBtn(p, 'Create a wallet on this device')).click(); await p.locator('.wallet-card').waitFor();
await p.getByRole('button', { name: 'Check test USDC balance' }).click(); await p.getByText(/Balance: 2\.50 test USDC/).waitFor();
// copy the address, "leave" for the faucet, the USDC arrives meanwhile, come back
await p.getByRole('button', { name: 'Copy wallet address' }).click();
await p.getByText('Address copied. r0 checks the test USDC balance again when you come back.').waitFor();
const vis = (v) => p.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, v);
await vis('hidden'); const away = reads; units = 12_500_000; await p.waitForTimeout(1000);
assert.equal(reads, away, 'read while hidden');
await vis('visible');
await p.getByText('Test USDC arrived: the balance went from 2.50 to 12.50.').waitFor({ timeout: 15000 });
await p.getByText(/Balance: 12\.50 test USDC/).waitFor();
const after = reads; await vis('hidden'); await vis('visible'); await p.waitForTimeout(800);
assert.equal(reads, after, 'still reading after it arrived');
assert.deepEqual(errors, []);
await b.close(); node.close();
console.log(`fundswatch: all passed (${browserName})`);
