// LCARD live check on production (2 live requests: one review, one seal), with operator credits restored from
// tools/operator-credits.ts (the public free claim is blocked). Makes a plan card and opens it on a fresh phone; then
// asks for a token card for a real Base token the test wallet never launched, which must be refused before a card is
// made (real chain reads through the relay).
// Usage: node tests/browser/launchcard-live.mjs https://app.r0.computer/ /tmp/r0-op <shotsDir> [model id] [token]
import { chromium } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';

const [url, restore, shots, model = 'Qwen/Qwen3.6-35B-A3B-FP8', token = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'] = process.argv.slice(2);
fs.mkdirSync(shots, { recursive: true });
const wallet = privateKeyToAccount(generatePrivateKey()), W = wallet.address.toLowerCase();
const b = await chromium.launch();
const errors = [];
async function ctxOf(name) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  p.setDefaultTimeout(30000);
  p.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  return { ctx, p };
}
const shot = (p, n) => p.screenshot({ path: `${shots}/${n}.png`, caret: 'initial', fullPage: true });
let cur;
try {
  const A = await ctxOf('creator'); cur = A.p;
  const p = A.p;
  await p.route('**/api/credits/free', (r) => r.abort());
  await p.goto(url);
  await p.getByText(/Skip intro|Device key only/).first().waitFor();
  if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 120000 });
  const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible()) await m.click();
  await acctItem(p, 'Settings');
  await p.getByRole('heading', { name: 'Your data' }).waitFor();
  await p.getByRole('button', { name: 'Restore from a backup' }).click();
  await p.getByLabel('Backup file').setInputFiles(`${restore}/credits.r0backup.json`);
  await p.locator('#bk-open').fill(fs.readFileSync(`${restore}/pass`, 'utf8').trim());
  await p.getByRole('button', { name: 'Restore', exact: true }).click();
  await p.getByText(/Restored: .*\d+ credits/).waitFor({ timeout: 120000 });
  await p.keyboard.press('Escape');
  await p.goto(url + '#/launch');
  await p.locator('h1', { hasText: 'Launch card' }).waitFor({ timeout: 60000 });
  const fill = (id, v) => p.locator(`#lc-${id}`).fill(v);
  await fill('wallet', W); await fill('name', 'Test Harbor'); await fill('ticker', 'TSTH');
  await fill('links', 'https://example.com'); await fill('supply', '1000000000');
  await fill('share', '5'); await fill('shareAt', W);
  await fill('fees', 'All fees go to the creator wallet.'); await fill('promises', 'Holders will earn rewards.');
  await fill('q', 'What should I fix first?');
  await p.locator('#lc-model').selectOption(model);
  const t0 = Date.now();
  await p.getByRole('button', { name: 'Ask the AI to review' }).click();
  await p.locator('.lc-round').first().waitFor({ timeout: 180000 });
  const review = await p.locator('.lc-round').first().innerText();
  console.log(`review in ${((Date.now() - t0) / 1000).toFixed(1)} s:\n${review.slice(0, 900)}\n`);
  await shot(p, 'lcard-plan');
  await fill('promises', 'No promises of returns. A monthly update on where the fees went.');
  const t1 = Date.now();
  await p.getByRole('button', { name: 'Seal the final plan' }).click();
  await p.locator('h2', { hasText: 'Sealed' }).or(p.locator('.error')).first().waitFor({ timeout: 180000 });
  if (await p.locator('.error').count()) throw new Error('seal: ' + await p.locator('.error').innerText());
  console.log(`sealed in ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  await p.getByRole('button', { name: 'Make the plan card' }).click();
  await p.locator('#lc-link').waitFor({ timeout: 60000 });
  const link = await p.locator('#lc-link').inputValue();
  fs.writeFileSync(`${shots}/plan-card-link.txt`, link + '\n');
  // a real Base token this wallet never launched: refused before a card is made
  await p.locator('#lc-token').fill(token);
  const msg = await p.locator('.lc-msg').innerText();
  await p.locator('#lc-sig').fill(await wallet.signMessage({ message: msg }));
  await p.getByRole('button', { name: 'Check and make the launch card' }).click();
  await p.locator('.lc-make .error').waitFor({ timeout: 120000 });
  const refusal = await p.locator('.lc-make .error').innerText();
  console.log('token card refused:', refusal);
  assert.match(refusal, /someone else's token|made after launch/);

  const B = await ctxOf('viewer'); cur = B.p;
  const direct = [];
  B.p.on('request', (q) => { if (!q.url().startsWith(new URL(url).origin)) direct.push(q.url()); });
  await B.p.goto(link);
  await B.p.locator('.share-verdict h2').waitFor({ timeout: 120000 });
  const verdict = await B.p.locator('.share-verdict').innerText();
  console.log('viewer:', verdict.replace(/\s+/g, ' '));
  assert.match(verdict, /Checked on this device/);
  assert.equal(await B.p.locator('.lc-round').count(), 1);
  assert.deepEqual(direct, []);
  await shot(B.p, 'lcard-card');
  assert.deepEqual(errors, [], errors.join('\n'));
  console.log('launchcard-live: ok, link', link.length, 'chars');
} catch (e) {
  if (cur) console.error('PAGE:', (await cur.locator('body').innerText().catch(() => '')).slice(0, 2500), '\nERRORS:', errors.join('\n'));
  throw e;
} finally { await b.close(); }
