// NIGHT-2j (demo stack): a desktop browser with two wallet extensions. window.ethereum belongs to the one that won the
// race (here "MetaMask"); both announce themselves (EIP-6963). Account offers one Connect button per wallet; connecting
// "Rabby" connects Rabby's account, the wallet lock and payments use Rabby from then on, also after a reload. With one
// wallet the screen is unchanged. Usage: node tests/browser/walletpick.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const MM = '0x1111111111111111111111111111111111111111', RB = '0x2222222222222222222222222222222222222222';
const b = await chromium.launch();
async function run(two) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.addInitScript(([mm, rb, two]) => {
    window.__asked = [];
    const mk = (name, addr) => ({ request: async ({ method }) => { window.__asked.push(name + ':' + method); if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [addr]; if (method === 'eth_chainId') return '0x14a34'; throw Object.assign(new Error('unsupported'), { code: 4200 }); } });
    const m = mk('MetaMask', mm), r = mk('Rabby', rb);
    window.ethereum = m;
    const ann = () => { window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: crypto.randomUUID(), name: 'MetaMask', rdns: 'io.metamask', icon: '' }, provider: m }) })); if (two) window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: crypto.randomUUID(), name: 'Rabby', rdns: 'io.rabby', icon: '' }, provider: r }) })); };
    window.addEventListener('eip6963:requestProvider', ann); ann();
  }, [MM, RB, two]);
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor(); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
  await accountPage(p, 'Wallet');
  if (!two) {
    await p.getByRole('button', { name: 'Connect MetaMask' }).or((await walletBtn(p, 'Connect browser wallet'))).first().waitFor();
    assert.equal(await p.getByRole('button', { name: 'Connect Rabby' }).count(), 0);
    await ctx.close(); return 'one wallet: single button as before';
  }
  await (await walletBtn(p, 'Connect MetaMask')).waitFor(); // APP-look: the Connect buttons are on "I already have a wallet"
  await p.getByRole('button', { name: 'Connect Rabby' }).click();
  await p.locator('.wallet-card').getByText(RB).waitFor();
  assert.ok(!(await p.evaluate(() => window.__asked)).some((x) => x.startsWith('MetaMask:eth_requestAccounts')), 'MetaMask was asked');
  // after a reload r0 still talks to Rabby (the pick is kept on this device)
  await p.reload();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
  await acctItem(p, /^Credits/);
  // APP-look: a pack is a tile on Credits that opens its page; the buy button is in that page's .packs
  await p.getByRole('dialog', { name: 'Credits' }).locator('.cr-tile').first().click();
  const credits = p.getByRole('dialog').last();
  await credits.locator('.packs').first().locator('button').first().click();
  await p.waitForFunction(() => window.__asked.length > 0);
  await p.waitForTimeout(800);
  const asked = await p.evaluate(() => window.__asked);
  assert.ok(asked.some((x) => x.startsWith('Rabby:')), 'Rabby was not asked: ' + asked.join(','));
  assert.ok(!asked.some((x) => x.startsWith('MetaMask:')), 'MetaMask was asked after the reload: ' + asked.join(','));
  assert.deepEqual(errors, []);
  await ctx.close(); return 'two wallets: one button each, Rabby connected and kept';
}
const r1 = await run(true), r2 = await run(false);
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, two: r1, one: r2 }));
