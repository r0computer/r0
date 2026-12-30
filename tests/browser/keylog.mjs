// E2E: public key log. "Verify this app" shows the key log check passing (keys from /config are logged, this app
// build too) and lists entries. A device whose saved head disagrees with the log (history rewritten) sees the check
// fail there, and the model badge fails, so nothing can be sent. Usage: node tests/browser/keylog.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { pageRow, closeRow } from './_look.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-keylog';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const res = {};
for (const [name, viewport] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  const ctx = await b.newContext({ viewport, serviceWorkers: 'block' });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(url + '#/integrity/keylog'); // APP-rest: the key log is a row of Verify this app; this address opens it
  await p.getByText("Keys r0 gave this device are in r0's public key log").first().waitFor({ timeout: 30000 });
  const t = await p.locator('.page').innerText();
  assert.match(t, /listed: relay encryption key, credit signing key, receipt key, post-quantum receipt key, (attestation result key, )?(checkpoint key, )?(Shielded invite ticket key, Shielded credit key, )?this app build/);
  assert.doesNotMatch(t, /not listed yet/);
  await closeRow(p);
  assert.match(await (await pageRow(p, 'All entries')).innerText(), /credit-issuer-key[\s\S]*app-build/);
  await closeRow(p); await pageRow(p, 'Public key log');
  await p.screenshot({ path: `${out}/66-keylog-${name}.png`, fullPage: false });
  const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('r0-keylog-head')));
  assert.ok(saved.size >= 5);
  assert.deepEqual(errors, []);

  // a device that saw a different history
  await p.evaluate(() => localStorage.setItem('r0-keylog-head', JSON.stringify({ size: 2, root: 'cd'.repeat(32) })));
  await p.reload();
  await pageRow(p, 'Public key log'); // the address went back to #/integrity when the row opened: a reload shows the page
  await p.getByText(/log history was rewritten since this device last checked/).first().waitFor({ timeout: 30000 });
  if (name === 'desktop') await p.screenshot({ path: `${out}/67-keylog-rewritten.png`, fullPage: false });
  await p.goto(url + '#/');
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Not verified: blocked|^Blocked$/ }).waitFor({ timeout: 60000 });
  res[name] = { saved: saved.size, tampered: 'blocked' };
  await ctx.close();
}
console.log(JSON.stringify(res));
await b.close();
