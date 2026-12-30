// U-share live check on production with operator credits (never the public free tier): one short question on the
// default model, Share (question and answer), then the link opened in a fresh phone context with no account.
//   node dist/tools/operator-credits.mjs --credits 8 "U-share live"   (writes /tmp/r0-op)
//   node tests/browser/prod-share.mjs https://app.r0.computer/ --restore /tmp/r0-op [shotsDir]
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const args = process.argv.slice(2);
const i = args.indexOf('--restore'); const restore = i >= 0 ? args.splice(i, 2)[1] : undefined;
const [url, shots] = args;
if (!url || !restore) { console.error('usage: prod-share.mjs <app url> --restore DIR [shotsDir]'); process.exit(2); }
const b = await chromium.launch();
const errors = [];
const fail = async (m) => { console.log('FAILED:', m, errors.slice(0, 3)); await b.close(); process.exit(1); };
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
const p = await ctx.newPage();
p.setDefaultTimeout(30000);
p.on('pageerror', (e) => errors.push(String(e)));
await p.route('**/api/credits/free', (r) => r.abort());
const settled = () => p.waitForFunction(() => { const t = document.querySelector('.badge')?.textContent ?? ''; return /Verified|Partly|Blocked|Not verified/.test(t) && !/Checking|Verifying/.test(t); }, null, { timeout: 180000 });
await p.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' });
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 60000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await settled().catch(() => fail('first check'));
await acctItem(p, 'Settings');
await p.getByRole('button', { name: 'Restore from a backup' }).click();
await p.getByLabel('Backup file').setInputFiles(`${restore}/credits.r0backup.json`);
await p.locator('#bk-open').fill(fs.readFileSync(`${restore}/pass`, 'utf8').trim());
await p.getByRole('button', { name: 'Restore', exact: true }).click();
await p.getByText(/Restored: .*\d+ credits/).waitFor({ timeout: 120000 }).catch(() => fail('restore'));
await p.keyboard.press('Escape');
for (let k = 0; ; k++) { try { await p.waitForTimeout(1000); await p.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' }); break; } catch (e) { if (k >= 3 || !/ERR_ABORTED|interrupted/.test(String(e))) throw e; } }
await settled().catch(() => fail('check after restore'));
const Q = 'In one short sentence: why is the sky blue?';
await p.locator('textarea').first().fill(Q);
await p.locator('.send').click();
await p.locator('.msg.assistant .share-act').last().waitFor({ timeout: 180000 }).catch(() => fail('no Share button (no receipt?)'));
const answer = (await p.locator('.msg.assistant .md').last().innerText()).trim();
await p.locator('.msg.assistant .share-act').last().click();
const sheet = p.locator('.sheet[aria-label="Share answer"]');
await sheet.getByLabel('Question and answer').check();
// U-share-proof-b: a NEAR answer keeps the enclave's reply, so the proof is offered (turned on here if reasoning left it off)
const box = sheet.locator('.share-proof input');
await box.waitFor({ timeout: 15000 }).catch(() => fail('no proof offered for this answer'));
await box.check();
await sheet.getByRole('button', { name: /question and answer/ }).click();
let proofFile;
if (await sheet.getByRole('button', { name: 'Save file with proof' }).count()) {
  const [dl] = await Promise.all([p.waitForEvent('download'), sheet.getByRole('button', { name: 'Save file with proof' }).click()]);
  proofFile = '/tmp/r0-share-prod-proof.json'; await dl.saveAs(proofFile); fs.chmodSync(proofFile, 0o600);
}
const link = await sheet.locator('.share-link').inputValue();
const V = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const v = await V.newPage();
v.on('pageerror', (e) => errors.push(String(e)));
await v.goto(link, { timeout: 120000 });
await v.locator('.share-verdict').waitFor({ timeout: 120000 }).catch(() => fail('no verdict'));
const verdict = await v.locator('.share-verdict').innerText();
const shown = await v.locator('.share-body').count() ? (await v.locator('.share-body').innerText()).includes(answer.slice(0, 30)) : false;
const checks = await v.locator('.share-page .checks li, .share-page .plain-checks li').allInnerTexts().catch(() => []);
if (shots) await v.screenshot({ path: `${shots}/share-prod-390.png`, fullPage: true, caret: 'initial' });
// The proof: from the file when it did not fit in a link, else from the link itself
const P = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const pv = await P.newPage();
pv.on('pageerror', (e) => errors.push(String(e)));
if (proofFile) { await pv.goto(url.replace(/\/?$/, '/') + '#/s', { timeout: 120000 }); await pv.locator('input[type=file]').setInputFiles(proofFile); }
else await pv.goto(link, { timeout: 120000 });
await pv.locator('.share-verdict').waitFor({ timeout: 120000 }).catch(() => fail('no verdict for the proof'));
const proofText = await pv.locator('.share-page').innerText();
const proof = /opened from the enclave's signed reply/i.test(proofText) && /decrypted on this device from the reply the enclave signed/.test(proofText);
const proofShown = await pv.locator('.share-body').count() ? (await pv.locator('.share-body').innerText()).includes(answer.slice(0, 30)) : false;
if (shots) await pv.screenshot({ path: `${shots}/share-proof-prod-390.png`, fullPage: true, caret: 'initial' });
console.log(JSON.stringify({ verdict, shown, proof, proofShown, proofFileBytes: proofFile ? fs.statSync(proofFile).size : 0, linkChars: link.length, answer: answer.slice(0, 200), checks: checks.map((c) => c.split('\n')[0]).slice(0, 12), errors }, null, 1));
fs.writeFileSync('/tmp/r0-share-prod-link.txt', link + '\n', { mode: 0o600 });
await b.close();
process.exit(/^(Verified answer|Partly verified answer)/.test(verdict) && shown && proof && proofShown && !errors.length ? 0 : 1);
