// U-r0guide live check on production at phone width, with operator credits (never the public free tier): a new chat
// per model, first message "when $r0 on base?", no persona chosen; prints the persona label and the answer.
//   node dist/tools/operator-credits.mjs --credits 8 "U-r0guide live"   (writes /tmp/r0-op)
//   node tests/browser/prod-r0guide.mjs https://app.r0.computer/ --restore /tmp/r0-op ["DeepSeek V4.1 Flash 1214" ...]
// With no model names: the start model only.
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const args = process.argv.slice(2);
const i = args.indexOf('--restore'); const restore = i >= 0 ? args.splice(i, 2)[1] : undefined;
const [url, ...names] = args;
if (!url || !restore) { console.error('usage: prod-r0guide.mjs <app url> --restore DIR'); process.exit(2); }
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
const results = [];
for (const name of names.length ? names : ['']) {
  if (results.length) { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible()) await m.click(); await p.getByRole('button', { name: 'New chat' }).first().click(); }
  if (name) {
    await p.locator('.model-btn').click();
    const opt = p.locator('.picker-opt').filter({ hasText: name });
    if (!(await opt.count())) await fail(`no option ${name}`);
    await opt.first().click();
    await settled().catch(() => fail('check of ' + name));
  }
  const model = (await p.locator('.model-btn').innerText()).trim();
  const n = await p.locator('.msg.assistant').count();
  await p.locator('textarea').first().fill('when $r0 on base?');
  await p.locator('.send').click();
  await p.locator('.msg.assistant').nth(n).getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 180000 }).catch(() => fail('no answer from ' + model));
  const label = await p.locator('.persona-row').innerText().catch(() => '');
  const ans = (await p.locator('.msg.assistant').last().locator('.md').first().innerText().catch(() => '')).trim();
  results.push({ model, label: label.replace(/\s+/g, ' ').trim(), answer: ans });
  await p.screenshot({ path: `/tmp/r0-prod-r0guide-${results.length}.png`, caret: 'initial' });
}
const wide = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
console.log(JSON.stringify({ ok: !errors.length && !wide, results, wide, errors }, null, 1));
await b.close();
