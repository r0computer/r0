// LCARD v2 live check on production (4 live requests: suggestions, one change with its possible warning, the check,
// the lock; default model unless one is given), with operator credits restored from
// tools/operator-credits.ts (the public free claim is blocked). Makes a plan card and opens it on a fresh phone; then
// asks for a token card for a real Base token the test wallet never launched, which must be refused before a card is
// made (real chain reads through the relay).
// Usage: node tests/browser/launchcard-live.mjs https://app.r0.computer/ /tmp/r0-op <shotsDir> [model id] [token]
import { chromium } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';

const [url, restore, shots, model = '', token = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'] = process.argv.slice(2);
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
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor();
  if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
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
  await p.getByRole('button', { name: 'Plan a token' }).click();
  if (model) { await p.getByRole('button', { name: 'Change model' }).click(); await p.locator('#lc-model').selectOption(model); }
  const timed = async (what, fn) => { const t = Date.now(); await fn(); console.log(`${what} in ${((Date.now() - t) / 1000).toFixed(1)} s`); };
  const tile = (h) => p.locator('.lc-tile').filter({ has: p.locator('h3', { hasText: new RegExp(`^${h}$`) }) });
  await p.locator('#lc-idea').fill('A small token for a neighbourhood book swap; fees buy new books for the shelf.');
  await timed('suggestions', async () => { await p.getByRole('button', { name: 'Suggest a plan' }).click(); await p.locator('.lc-tile').first().or(p.locator('.error')).first().waitFor({ timeout: 180000 }); });
  if (await p.locator('.error').count()) throw new Error('suggest: ' + await p.locator('.error').innerText());
  console.log('suggested:\n' + (await p.locator('.lc-tiles').innerText()).slice(0, 1500));
  await tile('Name and ticker').getByRole('button', { name: 'Use it' }).first().click();
  for (const h of ['Description', 'Picture idea', 'Lock', 'Fee split']) await tile(h).getByRole('button', { name: 'Use it' }).click();
  await tile('Creator share').getByRole('button', { name: 'Change it' }).click();
  await p.locator('#lc-ed-share').fill('30');
  await timed('change answered', async () => { await tile('Creator share').getByRole('button', { name: 'Save' }).click(); await tile('Creator share').getByRole('button', { name: 'Change it' }).or(p.locator('.error')).first().waitFor({ timeout: 180000 }); });
  console.log('share tile:', (await tile('Creator share').innerText()).replace(/\s+/g, ' '));
  await p.getByRole('button', { name: 'Nothing promised' }).click();
  await p.locator('#lc-wallet').fill(W); await p.locator('#lc-wallet').blur();
  await timed('check', async () => { await p.getByRole('button', { name: 'Ask the AI to check it' }).click(); await p.locator('.lc-points').or(p.locator('.error')).first().waitFor({ timeout: 180000 }); });
  console.log('check:\n' + await p.locator('.lc-points').innerText().catch(async () => 'ERROR ' + await p.locator('.error').innerText()));
  await shot(p, 'live-plan');
  await timed('locked', async () => { await p.getByRole('button', { name: 'Lock in this plan' }).click(); await p.locator('h2', { hasText: 'Locked' }).or(p.locator('.error')).first().waitFor({ timeout: 180000 }); });
  if (await p.locator('.error').count()) throw new Error('lock: ' + await p.locator('.error').innerText());
  await p.getByRole('button', { name: 'Make the card' }).click();
  await p.locator('#lc-link').or(p.locator('.lc-make .error')).or(p.getByText(/too long for a link/)).first().waitFor({ timeout: 120000 });
  if (!await p.locator('#lc-link').count()) throw new Error('make card: ' + await p.locator('.lc-make').innerText());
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
  await B.p.locator('.lc-ok, .share-verdict').first().waitFor({ timeout: 120000 });
  const verdict = await B.p.locator('.lc-ok, .share-verdict').first().innerText();
  console.log('viewer:', verdict.replace(/\s+/g, ' '));
  assert.match(verdict, /Checked on this device/);
  console.log('card:\n' + (await B.p.locator('.lcv').innerText()).slice(0, 1500));
  assert.deepEqual(direct, []);
  await shot(B.p, 'live-card');
  assert.deepEqual(errors, [], errors.join('\n'));
  console.log('launchcard-live: ok, link', link.length, 'chars');
} catch (e) {
  if (cur) console.error('PAGE:', (await cur.locator('body').innerText().catch(() => '')).slice(0, 2500), '\nERRORS:', errors.join('\n'));
  throw e;
} finally { await b.close(); }
