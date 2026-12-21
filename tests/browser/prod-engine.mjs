// Production check (no model requests): the badge details list the inference software check (engine named from the
// attested data, passing), the containers check (item 141) and the operator line, on desktop and mobile. Usage: node tests/browser/prod-engine.mjs [url] [outDir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const out = process.argv[3] ?? '/tmp/prod-engine';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const res = {};
for (const [name, viewport] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  const ctx = await b.newContext({ viewport });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  // This test machine's IP may have used its daily free credits: that 429 is expected and is the only one tolerated.
  const limited = [];
  p.on('response', (r) => { if (r.status() === 429) limited.push(new URL(r.url()).pathname); });
  let modelPosts = 0;
  p.on('request', (r) => { if (r.method() === 'POST' && /chat\/completions/.test(r.url())) modelPosts++; });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Verified|Partly/ }).waitFor({ timeout: 120000 });
  await p.locator('.badge').click();
  const eng = p.getByText("Inference software is not on r0's list of known-vulnerable builds");
  await eng.first().waitFor({ timeout: 30000 });
  await eng.first().scrollIntoViewIfNeeded();
  const text = await p.locator('body').innerText();
  assert.match(text, /(SGLang|vLLM) \(/);
  assert.match(text, /Who operates the machine/);
  await p.screenshot({ path: `${out}/engine-${name}.png`, fullPage: false, caret: 'initial' }); // caret hiding injects a style page watch reports
  // item 141: the containers check names what runs next to the model
  // item 142: on NEAR, containers with the Docker socket can replace others after boot, so never shown as passed
  assert.match(text, /Containers next to the model: pinned at boot, and who can change them/);
  assert.match(text, /not verifiable after boot/);
  assert.doesNotMatch(text, /none can be swapped by the operator/);
  const row = p.getByText('Containers next to the model: pinned at boot', { exact: false }).first();
  await row.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/containers-${name}.png`, fullPage: false, caret: 'initial' });
  const free429 = limited.length > 0 && limited.every((x) => x === '/api/credits/free');
  assert.deepEqual(errors.filter((e) => !(free429 && /status of 429/.test(e))), []);
  assert.equal(modelPosts, 0);
  res[name] = 'ok';
  await ctx.close();
}
console.log(JSON.stringify(res));
await b.close();
