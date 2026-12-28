// E2E (demo stack), REVIEW-A: (1) the Credits sheet with real sales on (main2 in /api/config, added in this browser
// only) shows the real purchase first and the test one under it, titled Test, and no sentence that denies the other;
// with real sales off, only the test words. (2) The receipt sheet says what a bare receipt rests on, offers the full
// proof first when the evidence is on this device and the receipt only under it, private and shareable told apart.
// (3) The onboarding cards' labels for screen readers ("What your device sees", not "What the your device sees").
// Phone 390 px. Usage: node tests/browser/reviewa.mjs <appUrl> <outDir>; WebKit iPhone: R0_BROWSER=webkit R0_DEVICE=iphone.
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-reviewa';
const engine = browserName + (process.env.R0_DEVICE === 'iphone' ? '-iphone' : '');
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ ...(process.env.R0_DEVICE === 'iphone' ? {} : { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }),
  extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
p.setDefaultTimeout(20000);
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
let main2 = false;
await p.route('**/api/config', async (r) => {
  const res = await r.fetch(); const j = await res.json();
  if (main2) j.main2 = { key: j.issuerKey, network: 'eip155:8453', payTo: '0x' + '1'.repeat(40), packs: j.packs, buy: '/credits/base/buy', limits: { purchaseUsdMax: 10, walletUsdPerDay: 10, totalUsdPerDay: 100 } };
  await r.fulfill({ response: res, json: j });
});
const DENY = /switched off|no real money|stay on Base Sepolia|still on Base Sepolia/i;

// 3. onboarding labels, read from the accessibility tree
await p.goto(url);
const labels = new Set();
for (let i = 0; i < 4; i++) {
  await p.locator('.sees-card').first().waitFor();
  for (const s of await p.locator('.sees-card').all()) labels.add(await s.getAttribute('aria-label'));
  const next = p.getByRole('button', { name: /^(Next|Continue)/ });
  if (!(await next.count())) break;
  await next.first().click();
}
for (const l of labels) assert.doesNotMatch(l, /\b(the|a|an) (your|the|a|an)\b/i, `label "${l}"`);
assert.ok(labels.has('What your device sees'), [...labels].join(' | '));
assert.ok(labels.has('What the relay sees') && labels.has('What the gateway sees'), [...labels].join(' | '));
await p.goto(url);
await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });

// 1a. real sales off: only the test words
const credits = p.getByRole('dialog', { name: 'Credits' });
await acctItem(p, /^Credits/);
await credits.getByRole('heading', { name: 'Buy with USDC (Base Sepolia testnet)' }).waitFor();
assert.equal(await credits.getByRole('region', { name: 'Buy with real USDC on Base' }).count(), 0);
assert.doesNotMatch(await credits.innerText(), /real USDC|switched off/i);
await p.keyboard.press('Escape');

// 2. receipt sheet (one demo answer)
await p.locator('textarea').fill('Hello from the review test');
await p.locator('.send').click();
await p.locator('.meta button.link').first().waitFor({ timeout: 40000 });
await p.locator('.meta button.link').first().click();
const rs = p.getByRole('dialog', { name: 'Answer receipt' });
await rs.getByText(/r0 and the enclave's key signed this/).waitFor();
await p.screenshot({ path: `${out}/review-receipt-top-${engine}.png`, caret: 'initial' });
const rt = await rs.innerText();
assert.match(rt, /relies on r0 for the link between that key and a checked machine/);
assert.doesNotMatch(rt, /proves which model/i);
const full = rs.getByRole('button', { name: 'Download full proof with conversation (private)' });
const small = rs.getByRole('button', { name: 'Download receipt with conversation (private)' });
await small.waitFor();
await full.waitFor({ timeout: 5000 }).catch(() => {}); // the evidence is read from the vault after the sheet opens
const demoReceipt = /\(demo\)/.test(await rs.innerText());
if (await full.count()) {
  // the full proof comes first and is the main button; the receipt only sits under it
  const [yf, ys] = [await full.boundingBox(), await small.boundingBox()];
  assert.ok(yf.y < ys.y, 'full proof is not above the receipt');
  assert.match(await full.getAttribute('class'), /\bbtn\b(?! ghost)/);
  assert.match(await small.getAttribute('class'), /ghost/);
  await rs.getByRole('button', { name: 'Download full proof, shareable (no chat text)' }).waitFor();
  const dl = p.waitForEvent('download'); await full.click();
  const j = JSON.parse(fs.readFileSync(await (await dl).path(), 'utf8'));
  assert.ok(j.evidence || j.attestation || j.bundle || JSON.stringify(j).includes('evidence'), 'full proof without evidence');
} else {
  // a demo receipt has no hardware evidence to keep; a real one without it must say so
  if (!demoReceipt) await rs.getByText(/no longer kept on this device/).waitFor();
  else console.log('reviewa: demo receipt, no full proof offered');
}
await rs.getByRole('button', { name: 'Download receipt, shareable (hashes only)' }).waitFor();
await p.screenshot({ path: `${out}/review-receipt-sheet-${engine}.png`, caret: 'initial' });
await p.keyboard.press('Escape');
await p.waitForFunction(() => !(history.state && history.state.r0layer));

// 1b. real sales on: real purchase first, the test one under it, titled Test
main2 = true;
await p.reload();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Blocked/ }).first().waitFor({ timeout: 30000 });
await acctItem(p, /^Credits/);
const real = credits.getByRole('heading', { name: 'Buy with real USDC on Base' });
const test = credits.getByRole('heading', { name: /^Test: buy with test USDC/ });
await real.waitFor(); await test.waitFor();
assert.ok((await real.boundingBox()).y < (await test.boundingBox()).y, 'test purchase above the real one');
assert.doesNotMatch(await credits.innerText(), DENY);
assert.ok(await credits.getByRole('button', { name: /^100 credits · 0\.10 test USDC$/ }).count() === 1, 'test pack not labelled test USDC');
await real.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/review-credits-sheet-${engine}.png`, caret: 'initial' });
await test.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/review-credits-test-${engine}.png`, caret: 'initial' });
await p.keyboard.press('Escape');
await p.waitForFunction(() => !(history.state && history.state.r0layer));

// Account's wallet line follows the switch too
await acctItem(p, 'Account');
const acct = p.getByRole('dialog', { name: 'Account' });
await acct.getByText(/real USDC on Base \(since 26 December 2026\)/).waitFor();
assert.doesNotMatch(await acct.innerText(), /test network only, no real money/i);

assert.deepEqual(errors, []);
await b.close();
console.log(`reviewa: pass (${engine})`);
