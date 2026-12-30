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
const p = await (await b.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } })).newPage();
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
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor({ timeout: 60000 });
const badge = await p.locator('.badge').innerText();
assert.doesNotMatch(badge, /blocked/);
// The checks above are cached, so only a message reaches the relay with the old key (self-audit 2026-12-22: without
// this the test passed no request through the relay after the wait and checked nothing).
await p.locator('textarea').fill('Short test after a key rotation');
await p.locator('.send').click();
await p.locator('.msg.assistant .receipt-act').first().waitFor( /* APP-look: the answer's Receipt (a failed answer has none) */ { timeout: 40000 }).catch(async (e) => { await p.screenshot({ path: `${out}/keyrotate-fail.png` }); console.log('PAGE', (await p.locator('body').innerText()).slice(0, 1500)); throw e; });
// Since item 85a the app sees from the stated lifetime that its key expired and reloads the configuration before
// sending, so the gateway usually never has to reject it; either path must end with a reloaded configuration.
console.log(JSON.stringify({ rejected, configs }));
assert.ok(configs >= 2, 'configuration reloaded (old key rejected ' + rejected + ' times)');
// The new key was taken only after the key log check (item 75); the integrity page shows it passed with that key.
await p.goto(url + '#/integrity');
await p.getByText("Keys r0 gave this device are in r0's public key log").waitFor({ timeout: 30000 });
const after = await p.locator('.page').innerText();
assert.notEqual(after.match(/Key (\d+) \(X25519 \+ ML-KEM-768\)/)?.[1], firstKey, 'the page shows the new key');
assert.doesNotMatch(after, /older relay encryption key|not in the log/);
assert.deepEqual(errors, []);
console.log(JSON.stringify({ firstKey, rejected, configs, badge }));
await b.close();
