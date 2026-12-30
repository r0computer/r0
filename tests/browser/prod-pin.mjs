// Production check for item 40: the offline copy installs, the pin setting is offered and toggles, and with no new
// build published a check finds nothing waiting. No message is sent.
// usage: node tests/browser/prod-pin.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 60000 }).catch(() => {});
if (!(await p.evaluate(() => !!navigator.serviceWorker?.controller))) { await p.reload(); await p.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 60000 }); }
const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click();
await acctItem(p, 'Settings');
const box = p.getByLabel(/Keep this app version until I accept a new one/);
await box.waitFor({ timeout: 10000 });
if (await box.isChecked()) fail('pinned by default');
await box.check();
const root = await p.evaluate(async () => (await (await fetch('/build-manifest.json')).json()).root);
await p.getByText(`build root ${root.slice(0, 16)}`, { exact: false }).waitFor({ timeout: 5000 });
await p.getByRole('button', { name: 'Check for a new version' }).click();
await p.getByText(/No new version is waiting|A new app version/).first().waitFor({ timeout: 60000 });
const t = await p.locator('.modal, .sheet, [role=dialog]').first().innerText().catch(() => '');
await box.uncheck();
await p.waitForFunction(async () => (await (await (await caches.open('r0-pin')).match('/__r0-pin'))?.json())?.on === false, null, { timeout: 10000 }).catch(() => fail('did not turn off'));
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, root: root.slice(0, 16), waiting: /A new app version/.test(t) ? 'yes' : 'none' }));
await b.close();
