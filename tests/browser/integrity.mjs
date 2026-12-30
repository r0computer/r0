// E2E: "Verify this app". The screen finds every loaded file in the build manifest with matching hashes and every
// chunk pinned by the import map. Tampering is caught: a changed lazy chunk is refused by the browser (integrity),
// a changed main script never runs, and a manifest whose list does not add up to its root shows a failure.
// Usage: node tests/browser/integrity.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pageRow, closeRow } from './_look.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-integrity';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const r = {};

async function page(viewport = { width: 1280, height: 900 }, touch = false) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  p.errors = [];
  p.on('pageerror', (e) => p.errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') p.errors.push(m.text()); });
  return p;
}

// 1. clean build: everything matches
const p = await page();
await p.goto(url + '#/integrity');
await p.getByRole('heading', { name: 'This app matches its build manifest' }).waitFor({ timeout: 30000 });
const t = await p.locator('.page').innerText();
assert.match(t, /every file this page loaded matches the manifest \((\d+) of \1\)/i);
assert.match(t, /Every script chunk is pinned by an integrity hash the browser enforces \((\d+) of \1\)/);
// APP-rest: the result and one line per check at first sight; the root hash, the key log and the advisories behind rows
assert.equal(await p.locator('.page .kv').count(), 0, 'no hash list at first sight');
let sh = await pageRow(p, 'Root hash and source commit');
const root = (await sh.locator('.kv dd').first().innerText()).trim();
await closeRow(p);
sh = await pageRow(p, 'What this page checks');
const manifest = await (await fetch(new URL('/build-manifest.json', url))).json();
assert.equal(root, manifest.root);
// Item 92: the advisory table built into the app.
const adv = await sh.locator('table.advisories').innerText();
assert.match(adv, /AMD AMD-SB-3059[\s\S]*Checked: r0's floor[\s\S]*Genoa, Bergamo, Siena \(EPYC 8004, 9004\): TCB\[SNP\] 0x1E or mitigation bit 6/);
assert.match(adv, /AMD-SB-3061[\s\S]*Not checkable/);
assert.match(adv, /Intel INTEL-SA-\*[\s\S]*the vendor's own verdict/);
await sh.locator('#advisories').scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/advisories-desktop.png` });
r.advisories = 'table shown';
await closeRow(p);
await p.screenshot({ path: `${out}/49-verify-app-desktop.png`, fullPage: true });
assert.deepEqual(p.errors, []);
r.clean = `root ${root.slice(0, 12)}…, ${Object.keys(manifest.files).length} files`;

// every file of the build (including the voice model)
await (await pageRow(p, 'Check every file')).getByRole('button', { name: /Check every file in the build/ }).click();
await p.getByRole('dialog').getByText(new RegExp(`matches the manifest \\(${Object.keys(manifest.files).length} of ${Object.keys(manifest.files).length}\\)`)).waitFor({ timeout: 120000 });
r.all = 'every file matches';

// 2. a tampered lazy chunk is refused by the browser (the app itself loads normally)
// WebKit does not apply import-map integrity to an import() started from Playwright's evaluate (outside any page
// script), so there the chunk is one the app loads itself: the verifier code, prefetched on the first screen.
const wk = browserName === 'webkit';
const chunk = Object.keys(manifest.files).find((f) => (wk ? /^\/assets\/dcap-.*\.js$/ : /^\/assets\/tinfoil-.*\.js$/).test(f));
assert.ok(chunk, 'lazy chunk present');
const q = await page();
await q.route('**' + chunk, async (route) => { const res = await route.fetch(); const body = (await res.text()) + '\n;globalThis.__tampered=1;'; await route.fulfill({ response: res, body }); });
await q.goto(url + (wk ? '' : '#/integrity'));
if (!wk) await q.getByRole('heading', { name: /build manifest/ }).waitFor({ timeout: 30000 });
else { await q.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); }
if (wk) await q.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/assets\/dcap-/.test(e.name)), null, { timeout: 30000 }).catch(() => {});
if (wk) await q.waitForTimeout(1500);
const loaded = wk ? (q.errors.some((e) => /integrity/i.test(e) && e.includes(chunk)) ? 'refused (by the app\'s own load)' : 'loaded')
  : await q.evaluate((c) => import(c).then(() => 'loaded', (e) => 'refused: ' + e.message), chunk);
assert.match(loaded, /^refused/);
assert.equal(await q.evaluate(() => globalThis.__tampered ?? null), null, 'tampered code did not run');
assert.ok(q.errors.some((e) => /integrity/i.test(e)), q.errors.join('\n'));
r.lazyChunk = 'refused by integrity';

// 3. a tampered start script never runs, and a tampered app file is refused by the start script's own load
for (const [re, name] of [[/^\/assets\/index-.*\.js$/, 'start script'], [/^\/assets\/App-.*\.js$/, 'app file']]) {
  const main = Object.keys(manifest.files).find((f) => re.test(f));
  assert.ok(main, name);
  const z = await page();
  await z.route('**' + main, async (route) => { const res = await route.fetch(); await route.fulfill({ response: res, body: '/* changed */' + (await res.text()) + '\n;globalThis.__tampered=1;' }); });
  await z.goto(url + '#/integrity');
  if (name === 'app file') await z.getByText('r0 could not be loaded').waitFor({ timeout: 15000 }); else await z.waitForTimeout(2000);
  assert.equal(await z.getByRole('heading').count(), 0, `tampered ${name} must not render`);
  assert.equal(await z.evaluate(() => globalThis.__tampered ?? null), null, `tampered ${name} did not run`);
  assert.ok(z.errors.some((e) => /integrity/i.test(e)), z.errors.join('\n'));
}
r.mainScript = 'refused by integrity';

// 4. a manifest that does not add up is reported
const w = await page();
await w.route('**/build-manifest.json', async (route) => { const res = await route.fetch(); const j = await res.json(); j.files['/index.html'] = '00'.repeat(32); await route.fulfill({ response: res, json: j }); });
await w.goto(url + '#/integrity');
await w.getByRole('heading', { name: 'Something does not match' }).waitFor({ timeout: 30000 });
const wt = await (await pageRow(w, 'Root hash and source commit')).innerText(); // the parts of each check, one tap deeper
assert.match(wt, /changed: \/index.html/);
r.badManifest = 'reported';

// 5. mobile layout
const m = await page({ width: 390, height: 844 }, true);
await m.goto(url + '#/integrity');
await m.getByRole('heading', { name: 'This app matches its build manifest' }).waitFor({ timeout: 30000 });
assert.ok(await m.evaluate(() => document.documentElement.scrollWidth) <= 390);
await m.screenshot({ path: `${out}/50-verify-app-mobile.png`, fullPage: true });
r.mobile = 'ok';

console.log(JSON.stringify(r, null, 1));
await b.close();
