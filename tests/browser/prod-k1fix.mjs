// K1-fix live check on production at phone width, with operator credits (never the public free tier): the owner's
// "amdc fiyatı ne?" is sent; r0 asks once; "Only this time" fetches keldrin's record; the answer is printed. With --no:
// "No", then the button under the answer (two live requests).
//   node dist/tools/operator-credits.mjs --credits 6 "K1-fix live"   (writes /tmp/r0-op)
//   node tests/browser/prod-k1fix.mjs https://app.r0.computer/ --restore /tmp/r0-op [--no]
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const args = process.argv.slice(2);
const no = args.includes('--no'); if (no) args.splice(args.indexOf('--no'), 1);
const i = args.indexOf('--restore'); const restore = i >= 0 ? args.splice(i, 2)[1] : undefined;
const [url] = args;
if (!url || !restore) { console.error('usage: prod-k1fix.mjs <app url> --restore DIR'); process.exit(2); }
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'tr-TR' });
const p = await ctx.newPage();
p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
// what the page encodes before sealing: did the no-guess rule go into the request? (only the yes/no and the stock named leave the page)
await p.addInitScript(() => { const enc = TextEncoder.prototype.encode; window.__rule = []; TextEncoder.prototype.encode = function (s) { if (typeof s === 'string' && s.includes('"messages"')) { const m = /The user's message names (.*?)No live market data/.exec(s); window.__rule.push(m ? [...('names ' + m[1]).matchAll(/(?:names |, and |tokenized version, )([A-Z][A-Za-z0-9.]*c)(?=,)/g)].map((x) => x[1]).join(' and ') : '-'); } return enc.call(this, s); }; });
await p.route('**/api/credits/free', (r) => r.abort());
const fail = async (m) => { console.log('FAILED:', m, errors.slice(0, 3)); await b.close(); process.exit(1); };
const settled = () => p.waitForFunction(() => { const t = document.querySelector('.badge')?.textContent ?? ''; return /Verified|Partly|Blocked|Not verified/.test(t) && !/Checking|Verifying/.test(t); }, null, { timeout: 180000 });
await p.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' });
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 60000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await settled().catch(() => fail('first check'));
const drawer = async () => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };
await drawer(); await acctItem(p, 'Settings');
await p.getByRole('button', { name: 'Restore from a backup' }).click();
await p.getByLabel('Backup file').setInputFiles(`${restore}/credits.r0backup.json`);
await p.locator('#bk-open').fill(fs.readFileSync(`${restore}/pass`, 'utf8').trim());
await p.getByRole('button', { name: 'Restore', exact: true }).click();
await p.getByText(/Restored: .*\d+ credits/).waitFor({ timeout: 120000 }).catch(() => fail('restore'));
await p.keyboard.press('Escape');
for (let k = 0; ; k++) { try { await p.waitForTimeout(1000); await p.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' }); break; } catch (e) { if (k >= 3 || !/ERR_ABORTED|interrupted/.test(String(e))) throw e; } }
await settled().catch(() => fail('check after restore'));
const box = p.locator('textarea').first();
const q = 'amdc fiyatı ne?';
await box.fill(q);
await p.locator('.stock-chip').first().waitFor({ timeout: 60000 }).catch(() => fail('no chip'));
const chip = await p.locator('.stock-chip').first().innerText();
await p.locator('.send').click();
await p.locator('.stock-ask').waitFor({ timeout: 30000 }).catch(() => fail('no question before sending'));
const askText = await p.locator('.stock-ask').innerText();
await p.locator('.stock-ask').getByRole('button', { name: no ? 'No' : 'Only this time' }).click();
await p.locator('.msg.assistant').first().waitFor({ timeout: 120000 }).catch(() => fail('no answer'));
await p.locator('.send:not(.stop)').waitFor({ timeout: 180000 });
const first = await p.locator('.msg.assistant').last().innerText();
let again = '';
if (no) {
  await p.locator('.stock-again button').waitFor({ timeout: 30000 }).catch(() => fail('no button under the answer'));
  await p.locator('.stock-again button').click();
  await p.waitForFunction(() => [...document.querySelectorAll('.msg.user')].at(-1)?.querySelector('.stock-checked'), null, { timeout: 120000 }).catch(() => fail('record not attached'));
  await p.waitForTimeout(500);
  await p.locator('.send:not(.stop)').waitFor({ timeout: 180000 });
  again = await p.locator('.msg.assistant').last().innerText();
}
const checked = await p.locator('.msg.user .stock-checked').allInnerTexts();
await p.screenshot({ path: `/tmp/r0-prod-k1fix${no ? '-no' : ''}.png`, caret: 'initial' });
const wide = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
console.log(JSON.stringify({ ok: !errors.length && !wide, chip, ask: askText.slice(0, 200), checked, rule: await p.evaluate(() => window.__rule), answer: first.slice(0, 1200), again: again.slice(0, 1200), wide, errors }));
await b.close();
