// E2E: the status page lists software changes per target (run against a gateway whose status file has changes).
// Usage: node tests/browser/changes.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-changes';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const res = {};
for (const [name, viewport] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  const p = await (await b.newContext({ viewport })).newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url + '#/status');
  await p.locator('.sline').first().click(); // APP-rest: a line opens its card in a sheet
  await p.locator('.scard').first().waitFor({ timeout: 30000 });
  const s = p.getByText(/changes? in software or Intel's verdict in the last 7 days/).first();
  await s.click();
  const t = await p.locator('.scard').first().innerText();
  assert.match(t, /Inference engine changed from SGLang 4995487837a5 to SGLang dd62d73d600d/);
  assert.match(t, /Latest deployed code changed/);
  await s.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/70-status-changes-${name}.png` });
  assert.deepEqual(errors, []);
  res[name] = 'ok';
}
console.log(JSON.stringify(res));
await b.close();
