// REVIEW-A on production (operator credits only, ONE message): the onboarding labels, the Credits sheet as production
// serves it (real sales on: real purchase first, the test one under it, titled Test, nothing that denies the other),
// Account's wallet line, and the receipt sheet of one real answer (receipt words, full proof first when the evidence is
// on this device). Phone 390 px; screenshots for the owner.
// usage: node tests/browser/prod-reviewa.mjs <app url> <out dir> --restore /tmp/r0-op
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const args = process.argv.slice(2);
const url = args[0], out = args[1], restore = args[args.indexOf('--restore') + 1];
if (!url || !out || !args.includes('--restore')) { console.error('usage: prod-reviewa.mjs <url> <out dir> --restore DIR'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await p.screenshot({ path: `${out}/fail.png`, caret: 'initial' }).catch(() => {}); await b.close(); process.exit(1); };
const drawer = async () => { const m = p.getByRole('button', { name: 'Menu', exact: true }); if (await m.isVisible()) await m.click(); };
const settled = () => p.waitForFunction(() => !(history.state && history.state.r0layer));
const r = {};

await p.goto(url);
await p.locator('.sees-card').first().waitFor();
r.labels = await p.locator('.sees-card').evaluateAll((s) => s.map((x) => x.getAttribute('aria-label')));
if (!r.labels.includes('What your device sees') || r.labels.some((l) => /the your/i.test(l))) await fail('labels ' + r.labels);
await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 120000 });

// Credits as production serves it
const cfg = await p.evaluate(async () => (await (await fetch('/api/config')).json()));
r.main2 = !!cfg.main2?.key;
await drawer(); await acctItem(p, /^Credits/);
const credits = p.getByRole('dialog', { name: 'Credits' });
const real = credits.getByRole('heading', { name: 'Buy with real USDC on Base' });
const test = credits.getByRole('heading', { name: r.main2 ? /^Test: buy with test USDC/ : 'Buy with USDC (Base Sepolia testnet)' });
await test.waitFor().catch(() => fail('test heading'));
if (r.main2) { await real.waitFor(); if ((await real.boundingBox()).y >= (await test.boundingBox()).y) await fail('real purchase not first'); }
const ct = await credits.innerText();
if (r.main2 && /switched off|no real money/i.test(ct)) await fail('a sentence denies real sales');
await (r.main2 ? real : test).scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/prod-credits-sheet.png`, caret: 'initial' });
await test.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/prod-credits-sheet-test.png`, caret: 'initial' });
await p.keyboard.press('Escape'); await settled();

await drawer(); await acctItem(p, 'Account');
const acct = p.getByRole('dialog', { name: 'Account' });
await acct.getByRole('heading', { name: 'Wallet' }).waitFor();
r.wallet = r.main2 ? await acct.getByText(/real USDC on Base \(since 26 December 2026\)/).count() : 1;
if (!r.wallet || /test network only, no real money/i.test(await acct.innerText())) await fail('Account wallet line');
await p.keyboard.press('Escape'); await settled();

// operator credits, then one short real answer
await drawer(); await acctItem(p, 'Settings');
await p.getByRole('heading', { name: 'Your data' }).waitFor();
await p.getByRole('button', { name: 'Restore from a backup' }).click();
await p.getByLabel('Backup file').setInputFiles(`${restore}/credits.r0backup.json`);
await p.locator('#bk-open').fill(fs.readFileSync(`${restore}/pass`, 'utf8').trim());
await p.getByRole('button', { name: 'Restore', exact: true }).click();
await p.getByText(/Restored: .*\d+ credits/).waitFor({ timeout: 120000 }).catch(() => fail('restore operator credits'));
await p.keyboard.press('Escape'); await settled(); await p.waitForTimeout(500);
await p.goto(url);
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 120000 });
await p.locator('textarea').fill('Say hello in five words.');
await p.locator('.send').click(); // on a phone Return is a new line
await p.locator('.send:not(.stop)').waitFor({ timeout: 180000 });
await p.locator('.meta button.link').first().waitFor({ timeout: 60000 }).catch(() => fail('no receipt link'));
await p.locator('.meta button.link').first().click();
const rs = p.getByRole('dialog', { name: 'Answer receipt' });
await rs.getByText(/r0 and the enclave's key signed this/).waitFor().catch(() => fail('receipt words'));
await p.screenshot({ path: `${out}/prod-receipt-sheet.png`, caret: 'initial' });
const full = rs.getByRole('button', { name: 'Download full proof with conversation (private)' });
await full.waitFor({ timeout: 8000 }).catch(() => {});
r.fullProof = (await full.count()) > 0;
if (r.fullProof) {
  const small = rs.getByRole('button', { name: 'Download receipt with conversation (private)' });
  if ((await full.boundingBox()).y >= (await small.boundingBox()).y) await fail('full proof not first');
  await full.scrollIntoViewIfNeeded();
} else if (!(await rs.getByText(/no longer kept on this device/).count())) await fail('neither full proof nor the note');
await p.screenshot({ path: `${out}/prod-receipt-downloads.png`, caret: 'initial' });
r.receiptText = (await rs.innerText()).slice(0, 160);
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, ...r }));
await b.close();
