// NIGHT-2k (demo stack): the user switches accounts inside the wallet while r0 is open. Account says the wallet now
// uses another account and offers "Use 0x…"; that connects the new account (payments use it from then on) and the
// note goes. Switching back to the connected account removes the note by itself. A wallet that gives no account (it
// was locked) shows no note. Desktop and a 390 px phone. Usage: node tests/browser/walletswitch.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import { acctItem, accountPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const A = '0x1111111111111111111111111111111111111111', B = '0x2222222222222222222222222222222222222222';
const b = await chromium.launch();
async function run(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.addInitScript(([a]) => {
    let acct = JSON.parse(sessionStorage.getItem('fake-acct') ?? 'null') ?? [a]; const hs = new Set(); // the wallet keeps its account over a reload
    window.__switch = (x) => { acct = x ? [x] : []; sessionStorage.setItem('fake-acct', JSON.stringify(acct)); for (const h of hs) h(acct); };
    window.__listeners = () => hs.size;
    window.ethereum = {
      request: async ({ method }) => { if (method === 'eth_requestAccounts' || method === 'eth_accounts') return acct; if (method === 'eth_chainId') return '0x14a34'; throw Object.assign(new Error('unsupported'), { code: 4200 }); },
      on: (ev, h) => { if (ev === 'accountsChanged') hs.add(h); }, removeListener: (ev, h) => { hs.delete(h); },
    };
  }, [A]);
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor(); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
  const ws = await accountPage(p, 'Wallet');
  // APP-look: the Connect buttons stand on the Wallet page's "I already have a wallet" row
  await ws.locator('.srow').filter({ hasText: /^\s*I already have a wallet/ }).click();
  await ws.getByRole('heading', { name: 'I already have a wallet', exact: true }).waitFor();
  await p.getByRole('button', { name: /^Connect (browser wallet|MetaMask)$/ }).first().click();
  const card = p.locator('.wallet-card');
  await card.getByText(A).waitFor();
  assert.equal(await card.getByText(/Your wallet now uses/).count(), 0);
  // switch in the wallet: the note and the button appear
  await p.evaluate((x) => window.__switch(x), B);
  await card.getByText('Your wallet now uses 0x2222…2222, not this address').waitFor();
  // back: the note goes by itself
  await p.evaluate((x) => window.__switch(x), A);
  await card.getByText(/Your wallet now uses/).waitFor({ state: 'detached' });
  // locked wallet (no account): no note
  await p.evaluate(() => window.__switch(null));
  await p.waitForTimeout(300);
  assert.equal(await card.getByText(/Your wallet now uses/).count(), 0);
  // switch again and take the new account
  await p.evaluate((x) => window.__switch(x), B);
  await card.getByRole('button', { name: 'Use 0x2222…2222' }).click();
  await card.getByText(B).waitFor();
  await p.getByText('Now using 0x2222…2222.').waitFor();
  await card.getByText(/Your wallet now uses/).waitFor({ state: 'detached', timeout: 5000 });
  // the listener follows the shown wallet: one at a time
  assert.equal(await p.evaluate(() => window.__listeners()), 1);
  // kept after a reload
  await p.reload();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
  await accountPage(p, 'Wallet');
  await p.locator('.wallet-card').getByText(B).waitFor();
  await p.waitForTimeout(500);
  assert.equal(await p.locator('.wallet-card').getByText(/Your wallet now uses/).count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
  return `${viewport.width}: note, back, locked, Use, kept`;
}
const r = [await run({ width: 1280, height: 860 }, false), await run({ width: 390, height: 844 }, true)];
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, runs: r }));
