// NIGHT-2l (demo stack, mock wallet): a history locked with a wallet signature, opened again where the wallet is off or
// on another account. The Unlock screen names the wallet that locked it; with no wallet it says so before the tap and
// what to turn on, and notices a wallet that turns up later; a tap without a wallet, or with another account, says
// which account is needed. The right account unlocks. Desktop and 390 px. Usage: node tests/browser/walletunlock.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import { privateKeyToAccount } from 'viem/accounts';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const A = '0x00000000000000000000000000000000000000aa', B = '0x00000000000000000000000000000000000000bb';
// NIGHT-44b: 'liar' shows account A but signs with this real key (a wallet that switched inside its prompt)
const liar = privateKeyToAccount('0x' + '11'.repeat(32)), liarShort = `${liar.address.slice(0, 6)}…${liar.address.slice(-4)}`.toLowerCase();
const b = await chromium.launch();
// localStorage 'wmode': 'none' = no wallet in this browser, 'late' = the wallet appears after 1.5 s, 'other' = account B
const wallet = `(() => {
  const hex = (u) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');
  const mode = localStorage.getItem('wmode') ?? '';
  const eth = { request: async ({ method, params }) => {
    const acct = localStorage.getItem('wmode') === 'other' ? '${B}' : '${A}';
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [acct];
    if (method === 'personal_sign' && localStorage.getItem('wmode') === 'liar') return window.__liarSign(params[0]);
    if (method === 'personal_sign') { const bytes = new Uint8Array(params[0].slice(2).match(/../g).map((h) => parseInt(h, 16))); const d = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))); return '0x' + d + d + '1b'; }
    throw new Error('unsupported ' + method);
  } };
  if (mode === 'none') return;
  if (mode === 'late') { setTimeout(() => { window.ethereum = eth; window.dispatchEvent(new Event('ethereum#initialized')); }, 1500); return; }
  window.ethereum = eth;
})();`;
async function run(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.exposeBinding('__liarSign', async (_s, hex) => liar.signMessage({ message: { raw: hex } }));
  await ctx.addInitScript(wallet);
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByRole('button', { name: 'Other options' }).click();
  await p.getByRole('button', { name: 'Use a wallet signature' }).click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
  const unlock = p.getByRole('button', { name: 'Unlock' });
  // 1. no wallet in this browser
  await p.evaluate(() => localStorage.setItem('wmode', 'none')); await p.reload();
  await unlock.waitFor();
  await p.getByText('Your history is locked with a wallet signature from 0x0000…00aa.').waitFor();
  await p.getByText(/No wallet found in this browser yet\. Turn on the wallet extension that holds 0x0000…00aa/).waitFor();
  await unlock.click();
  await p.getByRole('alert').filter({ hasText: 'No wallet found in this browser. Your history was locked by the wallet 0x0000…00aa: turn on the wallet extension that holds it, then tap Unlock.' }).waitFor();
  // 2. the wallet turns up late: the hint goes by itself
  await p.evaluate(() => localStorage.setItem('wmode', 'late')); await p.reload();
  await p.getByText(/No wallet found in this browser yet/).waitFor();
  await p.getByText(/No wallet found in this browser yet/).waitFor({ state: 'detached', timeout: 10000 });
  // 3. another account
  await p.evaluate(() => localStorage.setItem('wmode', 'other')); await p.reload();
  await unlock.click();
  await p.getByRole('alert').filter({ hasText: 'This history was locked by the wallet 0x0000…00aa, but your wallet now uses 0x0000…00bb. Switch to 0x0000…00aa in the wallet, then tap Unlock.' }).waitFor();
  assert.equal(await p.getByText(/No wallet found/).count(), 0);
  // 3b. NIGHT-44b: the wallet shows the right account and signs with another one: named, not only "does not fit"
  await p.evaluate(() => localStorage.setItem('wmode', 'liar')); await p.reload();
  await unlock.click();
  await p.getByRole('alert').filter({ hasText: `The wallet signed with ${liarShort}, not with 0x0000…00aa, the wallet that locked this history. Switch to 0x0000…00aa in the wallet, then tap Unlock.` }).waitFor();
  // 4. the right account unlocks
  await p.evaluate(() => localStorage.setItem('wmode', '')); await p.reload();
  await unlock.click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor();
  assert.deepEqual(errors, []);
  await ctx.close();
  return `${viewport.width}: named, no wallet, late wallet, other account, signed by another, unlocked`;
}
const r = [await run({ width: 1280, height: 860 }, false), await run({ width: 390, height: 844 }, true)];
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, runs: r }));
