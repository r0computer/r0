// U-manyimages (demo stack): several pictures in one message. Four large noisy photos (the worst case for JPEG) are
// made small enough to fit together, reach the simulated enclave in order with the hashes the app shows, a fifth is
// named as not attached, one can be taken out, and they come back in an edit.
// usage: node tests/browser/manyimages.mjs <app url> <out dir>
import { ownActions } from './_look.mjs';
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-manyimages'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const u32 = (n) => { const x = Buffer.alloc(4); x.writeUInt32BE(n); return x; };
const chunk = (t, d) => { const td = Buffer.concat([Buffer.from(t), d]); return Buffer.concat([u32(d.length), td, u32(crc32(td))]); };
function photo(name, W = 1600, H = 1200) { // grey noise
  const raw = randomBytes((W + 1) * H); for (let y = 0; y < H; y++) raw[y * (W + 1)] = 0;
  return { name, mimeType: 'image/png', buffer: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', Buffer.concat([u32(W), u32(H), Buffer.from([8, 0, 0, 0, 0])])), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]) };
}
const b = await chromium.launch();
await Promise.all([['mobile', 390, 844], ['desktop', 1280, 820]].map(async ([size, width, height]) => {
  const p = await b.newPage({ viewport: { width, height }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const errors = []; p.on('pageerror', (x) => errors.push(String(x))); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  let largest = 0; p.on('request', (r) => { largest = Math.max(largest, r.postDataBuffer()?.length ?? 0); });
  await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.locator('.model-btn').click(); await p.locator('.picker-opt', { hasText: 'Demo model 2' }).click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const pick = (f) => p.locator('.composer input[type=file]').setInputFiles(f);
  const box = p.locator('.composer textarea');
  await pick([photo('page1.png')]);
  await p.locator('.img-chip', { hasText: 'page1.png' }).waitFor({ timeout: 20000 });
  await pick([photo('page2.png'), photo('page3.png'), photo('page4.png'), photo('page5.png')]);
  await p.locator('.img-row li').nth(3).waitFor({ timeout: 30000 });
  await p.locator('.toast').getByText('Not attached: page5.png. A message can hold 5 documents and 4 images.').waitFor();
  assert.deepEqual(await p.locator('.img-name').allInnerTexts(), ['page1.png', 'page2.png', 'page3.png', 'page4.png']);
  await p.screenshot({ path: `${out}/manyimages-composer-${size}.png`, caret: 'initial' });
  assert.ok(await p.evaluate(() => { const r = document.querySelector('.composer textarea').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; }), 'message box out of sight');
  await box.fill('read these pages'); await box.press('Enter');
  const ans = p.locator('.msg.assistant').first();
  await ans.getByText('Images received').waitFor({ timeout: 40000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
  const got = [...(await ans.innerText()).matchAll(/(\d+) bytes, sha256 ([0-9a-f]{64})/g)];
  const shown = await p.locator('.msg-image img').evaluateAll((l) => l.map((i) => i.src.split(',')[1]));
  assert.equal(shown.length, 4);
  assert.deepEqual(got.map((g) => g[2]), shown.map((s) => createHash('sha256').update(Buffer.from(s, 'base64')).digest('hex')), 'the enclave got other pictures, or another order');
  assert.ok(shown.reduce((n, s) => n + s.length, 0) <= 640_000, 'too large together');
  assert.ok(largest < 1_500_000, `request of ${largest} bytes`);
  await p.screenshot({ path: `${out}/manyimages-chat-${size}.png`, caret: 'initial' });
  await ownActions(p); // APP-look: the own message's buttons show on hover or focus
  await p.getByRole('button', { name: 'Edit your last message' }).click();
  await p.locator('.img-row li').nth(3).waitFor();
  await p.getByRole('button', { name: 'Remove image page2.png' }).click();
  assert.deepEqual(await p.locator('.img-name').allInnerTexts(), ['page1.png', 'page3.png', 'page4.png']);
  assert.equal(await p.locator('.page-watch').count(), 0);
  assert.deepEqual(errors, []);
  await p.close();
}));
console.log(JSON.stringify({ ok: true }));
await b.close();
