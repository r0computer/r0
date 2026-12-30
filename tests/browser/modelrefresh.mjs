// Self-audit 2026-12-22 (demo stack): an open tab follows the gateway's model list. A model the gateway stops
// offering leaves the picker (a chat on it moves to another model), and a new one appears, without a reload.
// usage: node tests/browser/modelrefresh.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-modelrefresh'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.addInitScript(() => localStorage.setItem('r0-models-refresh-ms', '1500'));
let drop = false, configs = 0;
await p.route('**/api/config', async (r) => {
  configs++;
  const res = await r.fetch();
  const j = await res.json();
  if (drop) j.models = j.models.filter((m) => m.id !== 'demo/qwen-sim');
  await r.fulfill({ response: res, json: j });
});
await p.goto(url);
await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await p.locator('.model-btn').click();
await p.locator('.picker-opt', { hasText: 'Demo model 2' }).click();
await p.locator('.model-btn', { hasText: 'Demo model 2' }).waitFor({ timeout: 15000 });
const before = configs;
drop = true;
// the open chat moves to another model and the list no longer offers the dropped one
await p.locator(".model-btn", { hasText: /Demo model \(/ }).waitFor({ timeout: 10000 }).catch(async (e) => { console.error("configs", configs, "btn", await p.locator(".model-btn").innerText(), "ls", await p.evaluate(() => localStorage.getItem("r0-models-refresh-ms"))); throw e; });
assert.ok(configs > before, 'the configuration was not read again');
await p.locator('.model-btn').click();
await p.locator('.picker-list').waitFor();
assert.equal(await p.locator('.picker-opt', { hasText: 'Demo model 2' }).count(), 0, 'dropped model still offered');
await p.screenshot({ path: `${out}/modelrefresh-dropped.png`, caret: 'initial' });
drop = false;
await p.locator('.picker-opt', { hasText: 'Demo model 2' }).waitFor({ timeout: 10000 });
assert.deepEqual(errors, []);
console.log(JSON.stringify({ ok: true, configReads: configs }));
await b.close();
