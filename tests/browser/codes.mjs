// U-codes: a credit code typed into Credits ("Have a code?") becomes ordinary blind credits. A second use is refused,
// a wrong code is refused, and a claim whose answer is lost is asked for again when Credits opens (the credits
// arrive, the code is not used twice).
// Usage: node tests/browser/codes.mjs <app url> <gateway data dir>   (demo stack: data dir /tmp/r0t-data)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { acctItem, acctCredits, waitCredits } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/';
const data = process.argv[3] ?? '/tmp/r0t-data';
const make = (n) => execFileSync('bash', ['tools/make-code.sh', String(n), '--note', 'browser test'], { env: { ...process.env, R0_DATA: data }, encoding: 'utf8' }).match(/r0c-[A-Za-z0-9-]+/)[0];
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); p.setDefaultTimeout(20000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor({ timeout: 30000 });
await waitCredits(p, { min: 1 });
const field = () => p.getByRole('dialog').getByLabel('Credit code');
const use = async (code) => { await field().fill(code); await p.getByRole('dialog').getByRole('button', { name: 'Use code' }).click(); };
const status = () => p.getByRole('dialog').locator('.code-credits [role=status]');

// 1. a 7-credit code
const c1 = make(7), before = await acctCredits(p);
// APP-look: Credits > I have a code (the menu item reads "Credits" with the balance, so not _acct's creditsPage)
await acctItem(p, /^Credits/); await p.getByRole('dialog').locator('.credits2').waitFor();
await p.getByRole('dialog').locator('.srow').filter({ hasText: /^\s*I have a code/ }).click();
await p.getByRole('dialog').getByText('Have a code?').waitFor();
await use(c1);
await status().filter({ hasText: 'Added 7 credits from your code.' }).waitFor();
await waitCredits(p, { eq: before + 7 });
// 2. the same code again: used
await use(c1);
await status().filter({ hasText: /used|no longer/i }).waitFor();
// 3. a wrong code and a malformed one
await use('r0c-' + 'A'.repeat(26));
await status().filter({ hasText: /not|unknown|wrong/i }).waitFor();
await use('hello');
await status().filter({ hasText: 'This does not look like an r0 code' }).waitFor();
assert.equal(await acctCredits(p), before + 7);

// 4. the answer to the claim is lost: Credits opened again asks for it again, and the credits arrive once
const c2 = make(4), mid = await acctCredits(p);
let n = 0;
await ctx.route('**/relay', async (r) => { const a = await r.fetch(); if (++n === 2) return r.abort(); return r.fulfill({ response: a }); }); // 1 = probe, 2 = claim
await use(c2);
await status().filter({ hasText: 'No complete answer from r0' }).waitFor();
await ctx.unroute('**/relay');
assert.equal(await acctCredits(p), mid);
await p.keyboard.press('Escape');
await acctItem(p, /^Credits/);
// APP-look: the claim must be asked for again when Credits opens (its first level), as before; the words stand on
// Credits > I have a code
await p.getByRole('dialog').locator('.credits2').waitFor();
await waitCredits(p, { eq: mid + 4 }, 15000);
await p.getByRole('dialog').locator('.srow').filter({ hasText: /^\s*I have a code/ }).click();
await status().filter({ hasText: 'Added 4 credits from your code.' }).waitFor();
await p.waitForTimeout(500);
assert.equal(await acctCredits(p), mid + 4);
await p.getByRole('dialog').locator('.code-credits').screenshot({ path: '/tmp/r0-codes.png' });
assert.deepEqual(errors, []);
console.log('codes: ok (claim, used again refused, wrong refused, lost answer asked again)');
await b.close();
