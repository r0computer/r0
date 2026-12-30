// E2E (demo stack, item 103): the Verify page checks a downloaded r0 file against r0's public key log. The demo
// gateway logs the files next to its bundle (dist/cli/r0.mjs, dist/relay/r0-relay.mjs) when it starts.
// Usage: node tests/browser/download.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-download';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const r = {}, errors = [];
const good = path.resolve('dist/cli/r0.mjs');
const bad = path.join(out, 'r0.mjs');
fs.writeFileSync(bad, fs.readFileSync(good, 'utf8') + '\n// changed\n');

for (const [vp, tag] of [[{ width: 1280, height: 900 }, 'desktop'], [{ width: 390, height: 844 }, 'mobile']]) {
  const ctx = await b.newContext({ viewport: vp });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url + '#/verify/download'); // APP-rest: a row of the verify page; this address opens it
  const input = p.getByLabel('Choose downloaded r0 file');
  await input.setInputFiles(good);
  await p.getByRole('heading', { name: 'r0.mjs is a file r0 published' }).waitFor({ timeout: 30000 });
  const ok = await p.locator('.download-result').innerText();
  assert.match(ok, /This file is a download r0 published in its public key log[\s\S]*as r0\.mjs \(command line(, commit [0-9a-f]{12}( with uncommitted changes)?)?\)/);
  await p.locator('.download-result').scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/download-ok-${tag}.png` });
  await p.locator('.page-rows').getByRole('button', { name: 'Check a downloaded r0 file' }).click(); // a check closes the sheet so the result shows first
  await input.setInputFiles(bad);
  await p.getByRole('heading', { name: 'r0.mjs is not a file r0 published: do not run it' }).waitFor({ timeout: 30000 });
  assert.match(await p.locator('.download-result').innerText(), /is not in r0's public key log: do not run this file/);
  await p.locator('.download-result').scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/download-bad-${tag}.png` });
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflow, false, 'horizontal overflow on ' + tag);
  r[tag] = 'ok';
  await ctx.close();
}
await b.close();
assert.deepEqual(errors, []);
console.log(JSON.stringify({ ...r, errors }, null, 1));
