// X6 on the live app, no model request: Coinbase Wallet's in-app browser imitated (wallet handed to the page, no
// passkeys, no service worker, no new windows), 390x844. The device's real enclave check must end in "Verified".
// usage: R0_BROWSER=webkit node tests/browser/prod-walletview.mjs [url] [out dir]
import { chromium, browserName } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
import { mkdirSync } from 'node:fs';
const [url = 'https://app.r0.computer/', out = '/tmp/r0-walletview'] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
await ctx.addInitScript(() => {
  window.ethereum = { isCoinbaseWallet: true, isCoinbaseBrowser: true, request: async ({ method }) => { if (method === 'eth_requestAccounts') return ['0x00000000000000000000000000000000000000aa']; throw new Error('unsupported'); } };
  delete window.PublicKeyCredential; delete Navigator.prototype.serviceWorker; window.open = () => null;
});
const p = await ctx.newPage(); const errors = [], hosts = new Set();
p.on('pageerror', (e) => errors.push(String(e))); p.on('request', (r) => { if (/^http/.test(r.url())) hosts.add(new URL(r.url()).host); });
await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText(/You are in Coinbase Wallet's browser/).waitFor();
await p.getByRole('button', { name: /Device key only/ }).click();
const t = Date.now(); await p.locator('.badge').filter({ hasText: /^\s*Verified/ }).first().waitFor({ timeout: 45000 }).catch(() => errors.push('no Verified badge'));
const badge = await p.locator('.badge').first().innerText(); await p.screenshot({ path: `${out}/chat.png` });
await p.getByRole('button', { name: 'Menu', exact: true }).click(); await acctItem(p, 'Account');
await p.getByRole('button', { name: 'Connect Coinbase Wallet' }).click(); await p.getByText('Browser wallet connected.').waitFor({ timeout: 10000 });
const wide = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1); await b.close();
const ok = !errors.length && !wide && hosts.size === 1;
console.log(JSON.stringify({ ok, browser: browserName, badge, ms: Date.now() - t, wide, hosts: [...hosts], errors })); process.exit(ok ? 0 : 1);
