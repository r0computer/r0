// E2E: relay key rotation. Run against a gateway started with a short period, e.g. R0_OHTTP_ROTATE_MS=40000
// R0_OHTTP_GRACE_MS=20000. An open tab keeps working after its key is deleted: the gateway answers "unknown key",
// the app reloads the configuration, retries, and the new key is in the public key log.
// Usage: node tests/browser/keyrotate.mjs <appUrl> <outDir> <waitMs>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-keyrotate';
const wait = Number(process.argv[4] ?? 65000);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' })).newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
let rejected = 0, configs = 0;
p.on('response', async (r) => {
  if (r.url().endsWith('/api/config')) configs++;
  if (r.url().endsWith('/api/relay') && r.status() === 400) { try { if (/ohttp-key/.test(await r.text())) rejected++; } catch { /* */ } }
});
await p.goto(url + '#/integrity');
await p.getByText("Keys r0 gave this device are in r0's public key log").waitFor({ timeout: 30000 });
const before = await p.locator('.page').innerText();
const firstKey = before.match(/Key (\d+) \(X25519 \+ ML-KEM-768\)/)?.[1];
assert.ok(firstKey, 'key list shown');
await p.screenshot({ path: `${out}/68-key-rotation.png`, fullPage: true });
await p.waitForTimeout(wait); // the key this tab holds is now deleted on the gateway
await p.goto(url + '#/');
await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor({ timeout: 60000 });
const badge = await p.locator('.badge').innerText();
assert.doesNotMatch(badge, /blocked/);
assert.ok(rejected >= 1, 'gateway rejected the old key at least once');
assert.ok(configs >= 2, 'configuration reloaded');
await p.locator('.badge').click();
await p.getByText("Keys r0 gave this device are in r0's public key log").waitFor();
assert.deepEqual(errors, []);
console.log(JSON.stringify({ firstKey, rejected, configs, badge }));
await b.close();
