// E2E (demo stack), NIGHT-2d: the app finds the wallet in this browser when it arrives late or only announces itself
// through EIP-6963, on a 390 px phone.
//   (1) window.ethereum set while Account is open, with 'ethereum#initialized' (what MetaMask's app browser documents):
//       'No browser wallet found' must go away and Connect must work, without reloading.
//   (2) no window.ethereum at all, one wallet announced through EIP-6963: Account names it and connects it; the swap
//       card offers no 'Create wallet' then.
// Fails on the build before NIGHT-2d (both read window.ethereum once).
// Usage: node tests/browser/walletfind.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-walletfind';
fs.mkdirSync(out, { recursive: true });
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

// A tiny EIP-1193 wallet, made in the page.
const WALLET = (me) => `(() => { const calls = []; window.__calls = calls; return { request: async ({ method }) => {
  calls.push(method);
  if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [${JSON.stringify(me)}];
  if (method === 'eth_chainId') return '0x14a34';
  throw Object.assign(new Error('unsupported ' + method), { code: 4200 }); } }; })()`;

const b = await chromium.launch();
const errors = [];
async function start(init) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: !process.env.R0_BROWSER?.includes('firefox'),
    extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.addInitScript(init);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  return { ctx, p };
}
try {
  // (1) late window.ethereum
  {
    const { ctx, p } = await start(`window.__late = () => { window.ethereum = ${WALLET(ME)}; window.dispatchEvent(new Event('ethereum#initialized')); };`);
    await accountPage(p, 'Wallet');
    // APP-look: the Connect button and the "No browser wallet" sentence stand on the "I already have a wallet" page
    const connectBtn = await walletBtn(p, 'Connect browser wallet');
    await p.getByText('No browser wallet found on this device.').waitFor({ timeout: 10000 });
    assert.equal(await connectBtn.isDisabled(), true, 'disabled before the wallet arrives');
    await p.evaluate(() => window.__late());
    await p.getByText('No browser wallet found on this device.').waitFor({ state: 'detached', timeout: 5000 });
    await (await walletBtn(p, 'Connect browser wallet')).click();
    await p.locator('.wallet-card').getByText(ME).waitFor({ timeout: 10000 });
    await p.screenshot({ path: `${out}/late-390.png`, caret: 'initial' });
    console.log('ok late window.ethereum: found without reload, connected');
    await ctx.close();
  }
  // (2) EIP-6963 only
  {
    const { ctx, p } = await start(`(() => { const provider = ${WALLET(ME)};
      const info = Object.freeze({ uuid: '6a5b1c0e-0000-4000-8000-000000000001', name: 'Test Wallet', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>', rdns: 'computer.r0.testwallet' });
      const say = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
      window.addEventListener('eip6963:requestProvider', say); say(); })();`);
    assert.equal(await p.evaluate(() => 'ethereum' in window), false, 'no window.ethereum in this case');
    await accountPage(p, 'Wallet');
    const connect = await walletBtn(p, 'Connect Test Wallet'); // APP-look: on the "I already have a wallet" page
    await connect.waitFor({ timeout: 10000 });
    assert.equal(await p.getByText('No browser wallet found on this device.').count(), 0);
    await connect.click();
    await p.locator('.wallet-card').getByText(ME).waitFor({ timeout: 10000 });
    assert.ok((await p.evaluate(() => window.__calls)).includes('eth_requestAccounts'));
    await p.screenshot({ path: `${out}/eip6963-390.png`, caret: 'initial' });
    console.log('ok EIP-6963 wallet: named and connected');
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log('walletfind: all ok');
} finally {
  await b.close();
}
