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
  // The two credit claims are answered 429 in the browser (below): those are the only 429s tolerated.
  const limited = [];
  p.on('response', (r) => { if (r.status() === 429) limited.push(new URL(r.url()).pathname); });
  let modelPosts = 0;
  p.on('request', (r) => { if (r.method() === 'POST' && /chat\/completions/.test(r.url())) modelPosts++; });
  // NIGHT-1ai: the public free tier and the Shielded trial are never asked: both claims are answered here, as refused.
  const CLAIMS = ['/api/credits/free', '/api/credits/shielded-trial'];
  for (const c of CLAIMS) await p.route('**' + c, (r) => r.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"test: not asked"}' }));
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText(/Start without a lock|Device key only/).first().click();
  await p.locator('.badge').filter({ hasText: /Verified|Partly/ }).waitFor({ timeout: 120000 });
  await p.locator('.badge').click();
  // NIGHT-1ai: since the plain check rows (U-find), each row's technical label sits in its folded 'Details'.
  await p.locator('.sheet').waitFor();
  await p.evaluate(() => document.querySelectorAll('.sheet details').forEach((d) => { d.open = true; }));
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
  const free429 = limited.length > 0 && limited.every((x) => CLAIMS.includes(x));
  assert.deepEqual(errors.filter((e) => !(free429 && /status of 429/.test(e))), []);
  assert.equal(modelPosts, 0);
  res[name] = 'ok';
  await ctx.close();
}
console.log(JSON.stringify(res));
await b.close();
