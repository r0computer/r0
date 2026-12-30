// X6 on the live app, no model request: Coinbase Wallet's in-app browser imitated (wallet handed to the page, no
// passkeys, no service worker, no new windows), 390x844. The device's real enclave check must end in "Verified".
// usage: R0_BROWSER=webkit node tests/browser/prod-walletview.mjs [url] [out dir] [--restore /tmp/r0-op]
// --restore (X-live45): restores operator credits (tools/operator-credits.ts) and asks one short question there: ONE live
// model request. The public free-credit claim is blocked meanwhile.
import { chromium, browserName } from './_browser.mjs';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
import { mkdirSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2), ri = args.indexOf('--restore'), restore = ri < 0 ? '' : args.splice(ri, 2)[1];
const [url = 'https://app.r0.computer/', out = '/tmp/r0-walletview'] = args; mkdirSync(out, { recursive: true });
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
await ctx.addInitScript(() => {
  window.ethereum = { isCoinbaseWallet: true, isCoinbaseBrowser: true, request: async ({ method }) => { if (method === 'eth_requestAccounts') return ['0x00000000000000000000000000000000000000aa']; throw new Error('unsupported'); } };
  delete window.PublicKeyCredential; delete Navigator.prototype.serviceWorker; window.open = () => null;
});
const p = await ctx.newPage(); const errors = [], hosts = new Set(); let answer = '';
if (restore) await p.route('**/api/credits/free', (r) => r.abort());
p.on('pageerror', (e) => errors.push(String(e))); p.on('request', (r) => { if (/^http/.test(r.url())) hosts.add(new URL(r.url()).host); });
await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText(/You are in Coinbase Wallet's browser/).waitFor();
await p.getByRole('button', { name: /Start without a lock|Device key only/ }).click();
const t = Date.now(); await p.locator('.badge').filter({ hasText: /^\s*Verified/ }).first().waitFor({ timeout: 45000 }).catch(() => errors.push('no Verified badge'));
const badge = await p.locator('.badge').first().innerText(); await p.screenshot({ path: `${out}/chat.png` });
await p.getByRole('button', { name: 'Menu', exact: true }).click(); await accountPage(p, 'Wallet');
await (await walletBtn(p, 'Connect Coinbase Wallet')).click(); await p.getByText('Browser wallet connected.').waitFor({ timeout: 10000 });
const wide = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
if (restore) {
  try {
    await p.keyboard.press('Escape'); await p.getByRole('button', { name: 'Menu', exact: true }).click(); await acctItem(p, 'Settings');
    await p.getByRole('button', { name: 'Restore from a backup' }).click();
    await p.getByLabel('Backup file').setInputFiles(`${restore}/credits.r0backup.json`);
    await p.locator('#bk-open').fill(readFileSync(`${restore}/pass`, 'utf8').trim());
    await p.getByRole('button', { name: 'Restore', exact: true }).click();
    await p.getByText(/Restored: .*\d+ credits/).waitFor({ timeout: 120000 });
    await p.keyboard.press('Escape'); await p.goto(url);
    // production: the same Verified badge as above before anything is sent; the demo stack never shows it
    await (/^https:/.test(url) ? p.locator('.badge').filter({ hasText: /^\s*Verified/ }) : p.locator('.badge:not(.busy)')).first().waitFor({ timeout: 120000 })
      .catch(async () => { throw new Error(`not Verified after the restore: ${(await p.locator('.badge').allInnerTexts()).join(' | ').slice(0, 160)}`); });
    await p.locator('textarea').fill('Reply with one word: hello'); await p.locator('.send').click();
    await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 120000 });
    answer = (await p.locator('.msg.assistant').last().innerText()).trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!answer) errors.push('empty answer');
    await p.screenshot({ path: `${out}/answer.png` });
  } catch (e) { errors.push(`ask: ${String(e).slice(0, 200)}`); }
}
await b.close();
const ok = !errors.length && !wide && hosts.size === 1;
console.log(JSON.stringify({ ok, browser: browserName, badge, ms: Date.now() - t, wide, hosts: [...hosts], answer, errors })); process.exit(ok ? 0 : 1);
