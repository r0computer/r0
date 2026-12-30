// K1-chat live smoke on production, with operator credits (never the public free tier): type a question that names
// NVDA, see the chip, tap it (one keldrin Asset Check through r0's server), send to the start model, print the answer.
//   node dist/tools/operator-credits.mjs --credits 6 "K1-chat live"   (writes /tmp/r0-op)
//   node tests/browser/prod-stockchip.mjs https://app.r0.computer/ --restore /tmp/r0-op [--no-tap]
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const args = process.argv.slice(2);
const noTap = args.includes('--no-tap'); if (noTap) args.splice(args.indexOf('--no-tap'), 1); // ask without the record: the no-guess rule
const i = args.indexOf('--restore'); const restore = i >= 0 ? args.splice(i, 2)[1] : undefined;
const [url] = args;
if (!url || !restore) { console.error('usage: prod-stockchip.mjs <app url> --restore DIR'); process.exit(2); }
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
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
await box.fill(noTap ? 'What is the price of NVDA right now? One sentence.' : 'Is NVDA a real Coinbase token, and what does keldrin say about its price? Two sentences.');
const chip = p.locator('.stock-chip').first();
await chip.waitFor({ timeout: 60000 }).catch(() => fail('no chip'));
const label = await chip.innerText();
let told = '';
if (!noTap) {
  await chip.click();
  await p.locator('.doc-chip').getByText(/^stock /).waitFor({ timeout: 60000 }).catch(() => fail('no record attached'));
  told = await p.locator('.stock-told').innerText().catch(() => '');
}
await p.locator('.send').click();
await p.locator('.send:not(.stop)').waitFor({ timeout: 120000 });
const ans = await p.locator('.msg.assistant').last().innerText();
await p.screenshot({ path: '/tmp/r0-prod-stockchip.png', caret: 'initial' });
console.log(JSON.stringify({ ok: !errors.length, chip: label, told, rule: await p.evaluate(() => window.__rule), answer: ans.slice(0, 900), errors }));
await b.close();
