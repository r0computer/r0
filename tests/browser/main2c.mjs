// E2E (demo stack), MAIN2-c (on in production since 26 December 2026): the Credits screen's "Buy with real USDC on Base" section. The test
// adds a main2 block to /api/config in the browser only (the gateway never sends one while MAIN2 GO is missing):
//   no main2 -> no section; a wallet kept in this browser -> the section says why it cannot pay and the buttons stay off;
//   a browser wallet -> buttons on; a tap asks the wallet to switch to Base first and signs nothing when it refuses.
// Phone (390 px, touch) and desktop. Usage: node tests/browser/main2c.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-main2c';
fs.mkdirSync(out, { recursive: true });
const ME = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const b = await chromium.launch();
const errors = [];

async function run(viewport, touch, tag) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, isMobile: touch, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.addInitScript((me) => {
    globalThis.__r0WalletWaitMs = 3000;
    const W = window.__wallet = { calls: [], chain: '0x14a34', refuse: true };
    window.ethereum = { request: async ({ method, params }) => {
      W.calls.push({ method, params });
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [me];
      if (method === 'eth_chainId') return W.chain;
      if (method === 'wallet_switchEthereumChain') { if (W.refuse) throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); W.chain = params[0].chainId; return null; }
      throw Object.assign(new Error('unsupported ' + method), { code: 4200 });
    } };
  }, ME);
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(`${tag}: ${e}`));
  let main2 = false;
  await p.route('**/api/config', async (r) => {
    const res = await r.fetch(); const j = await res.json();
    if (main2) j.main2 = { key: j.issuerKey, network: 'eip155:8453', payTo: '0x' + '1'.repeat(40), packs: j.packs, buy: '/credits/base/buy', limits: { purchaseUsdMax: 10, walletUsdPerDay: 10, totalUsdPerDay: 100 } };
    await r.fulfill({ response: res, json: j });
  });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const credits = p.getByRole('dialog', { name: 'Credits' });
  // a sheet closed with Escape takes its history entry back (history.go) a moment later: reload only after that,
  // else the reload is aborted by the app's own step back
  const settled = () => p.waitForFunction(() => !(history.state && history.state.r0layer));
  // The main2 block is made up in this browser, so its key is not in the demo stack's public key log: the key log check
  // then blocks sending, as it must for an unlogged key. Whether the badge says Demo mode first or Blocked first is only
  // timing, so after such a reload either one counts as "the app has started".
  const started = () => p.locator('.badge').filter({ hasText: main2 ? /Demo mode|Verified|Blocked/ : /Demo mode|Verified/ }).first().waitFor({ timeout: 30000 });
  const reload = async () => { await credits.waitFor({ state: 'detached' }).catch(() => {}); await settled(); await p.reload(); };
  const section = credits.getByRole('region', { name: 'Buy with real USDC on Base' });

  // 1. off (as in production today): no section
  await acctItem(p, /^Credits/);
  await credits.getByRole('heading', { name: /Buy with USDC \(Base Sepolia/ }).waitFor();
  assert.equal(await section.count(), 0, 'mainnet section shown without main2');
  await p.keyboard.press('Escape');

  // 2. on, with a wallet kept in this browser: why it cannot pay, buttons off
  main2 = true;
  await reload();
  await started();
  await acctItem(p, 'Account');
  await p.getByRole('button', { name: 'Create a wallet on this device' }).click();
  const skip = p.getByRole('button', { name: 'Skip for now' });
  await skip.click();
  await p.locator('.wallet-card').waitFor();
  await p.keyboard.press('Escape');
  await acctItem(p, /^Credits/);
  await section.waitFor();
  await section.getByText(/wallet app you control/).waitFor();
  const btns = section.locator('.packs button');
  assert.ok(await btns.count() >= 1);
  for (const x of await btns.all()) assert.ok(await x.isDisabled(), 'a pack button is on with a wallet kept in this browser');
  assert.match(await section.innerText(), /free, code and test credits first/);
  await section.scrollIntoViewIfNeeded(); await section.screenshot({ path: `${out}/main2c-local-${tag}.png`, caret: 'initial' });
  await p.keyboard.press('Escape');

  // 3. a browser wallet: buttons on; a refused switch to Base signs nothing and says so
  await acctItem(p, 'Account');
  await p.getByRole('button', { name: 'Remove wallet from this device' }).click();
  const tick = p.getByLabel(/I understand that this wallet/); if (await tick.count()) await tick.check(); // NIGHT-2w: a wallet never backed up
  await p.locator('.btn.danger', { hasText: /^Remove$/ }).click();
  await p.getByRole('button', { name: 'Connect browser wallet' }).click();
  await p.locator('.wallet-card').getByText(ME).waitFor();
  await p.keyboard.press('Escape');
  await acctItem(p, /^Credits/);
  await section.waitFor();
  assert.equal(await section.getByText(/wallet app you control/).count(), 0, 'refusal note shown for a browser wallet');
  // NIGHT-2i: test credits from a browser wallet that is on Ethereum and refuses the switch to Base Sepolia: one plain
  // sentence, nothing signed (the switch used to be swallowed and the wallet asked to sign on the wrong network)
  await p.evaluate(() => { window.__wallet.chain = '0x1'; window.__wallet.calls.length = 0; });
  // REVIEW-A: with real sales on, the real purchase comes first; the test packs are labelled test USDC
  const testPack = credits.getByRole('button', { name: /test USDC$/ }).first();
  await testPack.click();
  await credits.locator('p[role=status]').filter({ hasText: /stayed on Ethereum.*Nothing was sent/ }).waitFor({ timeout: 30000 });
  const tcalls = await p.evaluate(() => window.__wallet.calls);
  assert.equal(tcalls.find((c) => c.method === 'wallet_switchEthereumChain')?.params?.[0]?.chainId, '0x14a34', 'not asked to switch to Base Sepolia');
  assert.ok(!tcalls.some((c) => c.method.startsWith('eth_sign')), 'test credits signed on the wrong network');
  await p.evaluate(() => { window.__wallet.chain = '0x14a34'; window.__wallet.calls.length = 0; });
  await btns.first().and(p.locator(':enabled')).waitFor();
  await btns.first().click();
  await section.locator('[role=status]').filter({ hasText: /stayed on Base Sepolia.*Nothing was sent/ }).waitFor({ timeout: 30000 });
  const calls = await p.evaluate(() => window.__wallet.calls.map((c) => c.method));
  assert.ok(calls.includes('wallet_switchEthereumChain'), 'the wallet was not asked to switch to Base');
  assert.ok(!calls.some((m) => m.startsWith('eth_sign')), 'something was signed: ' + calls.join(','));
  const asked = await p.evaluate(() => window.__wallet.calls.find((c) => c.method === 'wallet_switchEthereumChain')?.params?.[0]?.chainId);
  assert.equal(asked, '0x2105', 'switch asked for another network than Base');
  await section.screenshot({ path: `${out}/main2c-browser-${tag}.png`, caret: 'initial' });
  // the wallet now accepts Base: the demo gateway has no mainnet sales (as production today), said in one sentence
  await p.evaluate(() => { window.__wallet.refuse = false; });
  await btns.first().click();
  await section.locator('[role=status]').filter({ hasText: /does not sell credits for real USDC right now\. Nothing was paid\./ }).waitFor({ timeout: 30000 });
  assert.ok(!(await p.evaluate(() => window.__wallet.calls.map((c) => c.method))).some((m) => m.startsWith('eth_sign')), 'something was signed');
  // the section fits the phone: nothing past the right edge
  const over = await section.evaluate((s) => [...s.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).length);
  assert.equal(over, 0, `${over} elements past the right edge`);
  console.log(`${tag}: off hidden, local refused, browser wallet asked for Base (refused, nothing signed)`);
  await ctx.close();
}

try {
  await run({ width: 390, height: 844 }, true, '390');
  if (process.env.R0_DEVICE !== 'iphone') await run({ width: 1280, height: 860 }, false, '1280'); // the iPhone device forces a phone
  assert.deepEqual(errors, []);
  console.log('main2c: pass');
} finally { await b.close(); }
