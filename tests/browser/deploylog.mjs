// Item 144: deploy log changes since your last chat. After a message the sheet says no new deploy actions; the
// simulated enclave then appends one ("deploy test"), and after Re-verify the sheet lists it.
// usage: node tests/browser/deploylog.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { everyCheck } from './_acct.mjs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-deploylog'] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const send = async (text, n) => {
  await p.locator('textarea').fill(text);
  await p.locator('.send').click();
  await p.locator('.msg.assistant').nth(n).getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  await p.locator('.send:not(.stop)').waitFor();
};
await send('First message for the deploy log test', 0);
await p.locator('.badge').click();
await everyCheck(p); // APP-look: the deploy log note is on the check sheet's "Every check, one by one" page
const note = p.locator('.since-last .deploy-log');
await note.waitFor({ timeout: 10000 });
if (!/^No new entries in this enclave's attested deploy log since your last chat \(\d+ entries\)\.$/.test((await note.innerText()).trim())) await fail('same: ' + await note.innerText());
await p.keyboard.press('Escape');
await send('deploy test please', 1);
await p.locator('.badge').click();
await everyCheck(p); await p.getByText('Re-verify now').click();
await p.getByText('Re-verify now').waitFor({ timeout: 30000 });
await p.waitForFunction(() => /logged 1 new deploy action in this enclave/.test(document.querySelector('.since-last .deploy-log')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => {});
const t = (await note.innerText()).replace(/\s+/g, ' ');
if (!/The provider's deploy manager logged 1 new deploy action in this enclave since the chat before/.test(t)) await fail('grew: ' + t);
if (!/compose_up demo\/engine\.yaml at de0000000\d \(demo-engine, demo-sidecar\)/.test(t)) await fail('action line: ' + t);
await note.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/deploy-log-desktop.png`, caret: 'initial' });
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, text: t.slice(0, 200) }));
await b.close();
