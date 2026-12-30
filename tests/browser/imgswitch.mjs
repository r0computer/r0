// NIGHT-1e: a new user on a phone sends a photo. The default model does not read images. Before: the attach button
// offered no images at all (the iPhone photo library did not appear), and a pasted or dropped photo was refused with
// "Pick a model tagged Reads images": open the list, find the tag, wait for its check, attach again. Now the attach
// button offers images, and a photo waits (not attached, nothing sent) beside a one-tap "Use <model>" whose enclave is
// checked first; the switch attaches it. "Not now" drops it.
// usage: node tests/browser/imgswitch.mjs <app url> [out dir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deflateSync } from 'node:zlib';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0t-imgswitch'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
function crc32(b) { let c, crc = 0xffffffff; for (const x of b) { c = (crc ^ x) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); }
const W = 300, H = 200, raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = y * (W * 3 + 1) + 1 + x * 3; raw[o] = x % 256; raw[o + 1] = y; raw[o + 2] = 90; }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
const photo = { name: 'IMG_0001.png', mimeType: 'image/png', buffer: png };

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo/ }).waitFor({ timeout: 60000 });
await p.locator('.acct-credits[data-credits="20"]').waitFor({ state: 'attached', timeout: 60000 }); // APP-look: the balance at the foot of the menu
const input = p.locator('input[type=file][multiple]').first();
// 1. The attach button offers photos even though this model does not read them.
assert.match(await input.getAttribute('accept'), /image\/jpeg/, 'attach button offers no images');
// 2. A photo waits beside a one-tap switch; nothing is attached or sent.
await input.setInputFiles(photo);
const notice = p.locator('.img-else');
await notice.waitFor({ timeout: 10000 });
assert.match(await notice.innerText(), /does not read images, so your image is not attached yet\. Demo model 2 \(simulated\) reads images \(2 credits a message\)\./);
const use = notice.getByRole('button', { name: 'Use Demo model 2 (simulated)' });
await use.waitFor({ timeout: 30000 });
assert.equal(await p.locator('.img-chip').count(), 0, 'attached to a model that does not read images');
if (browserName === 'chromium') await p.screenshot({ path: `${out}/imgswitch-notice-390.png`, caret: 'initial' });
const t0 = Date.now();
await use.click();
await p.locator('.img-chip').waitFor({ timeout: 10000 });
const switchS = (Date.now() - t0) / 1000;
assert.match(await p.locator('.img-chip').innerText(), /IMG_0001\.png/);
assert.match(await p.locator('.model-btn').innerText(), /Demo model 2/);
assert.equal(await notice.count(), 0, 'notice stays after the switch');
// 3. Sent to the enclave like any picture.
await p.getByLabel('Message', { exact: true }).fill('what is in this picture');
await p.locator('.send').click();
const ans = p.locator('.msg.assistant').first();
await ans.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
assert.match(await ans.innerText(), /Images received: \d+ bytes/);
if (browserName === 'chromium') await p.screenshot({ path: `${out}/imgswitch-answer-390.png`, caret: 'initial' });
// 4. New chat on the first model: "Not now" drops the photo; the next photo asks again.
await p.locator('.model-btn').click(); await p.locator('.picker-opt', { hasText: 'Demo model (simulated)' }).click(); // APP-look: the list shows the current model first, so pick the first model by its name
assert.doesNotMatch(await p.locator('.model-btn').innerText(), /Demo model 2/);
await p.getByRole('button', { name: 'Menu', exact: true }).click(); await p.locator('.drawer .new-row').click(); await p.waitForTimeout(400); // APP-look: New chat is a row in the menu (and an icon in the bar)
await input.setInputFiles(photo);
await notice.waitFor({ timeout: 10000 });
await notice.getByRole('button', { name: 'Not now' }).click();
assert.equal(await notice.count(), 0); assert.equal(await p.locator('.img-chip').count(), 0);
await input.setInputFiles(photo);
await notice.waitFor({ timeout: 10000 });
// 5. Picking the model from the list by hand attaches it too.
await p.locator('.model-btn').click(); await p.locator('.picker-opt', { hasText: 'Demo model 2' }).click();
await p.locator('.img-chip').waitFor({ timeout: 10000 });
assert.deepEqual(errors, []);
console.log(JSON.stringify({ ok: true, browser: browserName, switchS }));
await b.close();
