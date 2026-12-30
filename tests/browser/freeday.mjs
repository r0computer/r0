// FREE-day (owner, 2026-12-26): with the boost on, devices on one network address each get a grant of 20 free
// credits (up to 5 a day); when the free credits for everyone are used up, the app says so plainly (not "your
// address took them"), nothing is sent, and the typed text is kept (as the question, with Edit and Try again).
// Stack: R0_FREE_BOOST_UNTIL=<a time within 7 days> R0_FREE_BOOST_GRANTS=5 R0_FREE_BOOST_TOTAL=40 (two grants for everyone).
// Usage: node tests/browser/freeday.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-freeday';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
async function device(w = 390) {
  const ctx = await b.newContext({ viewport: { width: w, height: 844 } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.empty').waitFor();
  return p;
}
// APP-look: the balance is at the foot of the side menu (data-credits on the Account row), no longer under the empty chat
const balance = async (p) => `balance ${await p.locator('.acct-row').getAttribute('data-credits')}`;
// two devices behind the same address: each gets its own grant of 20 (before the boost, the second got nothing)
for (const i of [1, 2]) {
  const p = await device();
  await p.waitForFunction(() => /^[1-9]/.test(document.querySelector('.acct-row')?.getAttribute('data-credits') ?? ''), null, { timeout: 30000 });
  assert.match(await balance(p), /balance 20\b/, `device ${i}`);
  await p.context().close();
}
// the third: the 40 for everyone are used up
const p = await device();
const chip = p.locator('.chip.notice', { hasText: /for everyone are used up/ });
await chip.waitFor({ timeout: 30000 });
assert.doesNotMatch(await chip.innerText(), /your network address/);
const typed = 'Draft a short note to my landlord about the heating.';
await p.locator('textarea').first().fill(typed);
await p.locator('textarea').first().press('Enter');
await p.waitForTimeout(1500);
const body = await p.locator('main').innerText();
assert.match(body, /for everyone are used up/);
// the typed text is kept: it stays in the chat as the question, with Edit and Try again, and the answer says why
assert.equal(await p.locator('.msg.user').last().innerText().then((t) => t.includes(typed)), true, 'the typed text is kept as the question');
await p.getByRole('button', { name: /Try again/ }).first().waitFor();
assert.match(await p.locator('.msg-error, .error, [class*=err]').filter({ hasText: /for everyone are used up/ }).first().innerText(), /Nothing was sent/);
await p.screenshot({ path: `${out}/all-used-up-390.png`, caret: 'initial' });
assert.deepEqual(errors, []);
console.log('freeday: ok'); await b.close();
