// U-bigsync, U-synccode, U-syncoff (demo stack started with R0_SYNC_HOLD_MS=1): a chat with four pictures reaches a
// second browser, a new message does not upload the pictures again, a code with one wrong letter is refused, and sync
// turned off (copy deleted) while a round runs on its own stays off.
// usage: node tests/browser/syncfiles.mjs <app url> <out dir> <gateway data dir>
import { chromium } from './_browser.mjs';
import { acctItem } from './_acct.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { randomBytes } from 'node:crypto';
const [url = 'http://127.0.0.1:14175/', out = '/tmp/r0-syncfiles', data = '/tmp/r0t-data-14175'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const u32 = (n) => { const x = Buffer.alloc(4); x.writeUInt32BE(n); return x; };
const chunk = (t, d) => { const td = Buffer.concat([Buffer.from(t), d]); return Buffer.concat([u32(d.length), td, u32(crc32(td))]); };
function photo(name, W = 1600, H = 1200) {
  const raw = randomBytes((W + 1) * H); for (let y = 0; y < H; y++) raw[y * (W + 1)] = 0;
  return { name, mimeType: 'image/png', buffer: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', Buffer.concat([u32(W), u32(H), Buffer.from([8, 0, 0, 0, 0])])), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]) };
}
const b = await chromium.launch(), errors = [];
const look = async (e) => { let i = 0; for (const c of b.contexts()) for (const p of c.pages()) { await p.screenshot({ path: `${out}/fail-${i++}.png`, caret: 'initial' }).catch(() => {}); console.log((await p.locator('body').innerText().catch(() => '')).slice(-900)); } console.log(String(e).slice(0, 600)); process.exit(1); };
process.on('uncaughtException', look); process.on('unhandledRejection', look);
async function device(width, height) {
  const p = await b.newPage({ viewport: { width, height }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  p.on('pageerror', (x) => errors.push(String(x))); p.on('console', (m) => { if (m.type() === 'error' && !/40[0-9]|41[0-9]/.test(m.text())) errors.push(m.text()); });
  p.on('dialog', (d) => d.accept());
  await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 12000 });
  return p;
}
const drawer = async (p) => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };
const settings = async (p) => { await drawer(p); await acctItem(p, 'Settings'); await p.getByRole('heading', { name: 'Sync between your devices' }).waitFor(); };
const done = (p) => p.locator('.send:not(.stop)').waitFor({ timeout: 12000 });
const others = new Set(); // mailboxes other tests left on this stack
const boxes = () => { const d = path.join(data, 'sync'); return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json') && !others.has(f)) : []; };
for (const f of boxes()) others.add(f);

const A = await device(1280, 860);
await A.locator('.model-btn').click(); await A.locator('.picker-opt', { hasText: 'Demo model 2' }).click();
for (const n of [1]) {
  await A.locator('.composer input[type=file]').setInputFiles([1, 2, 3, 4].map((i) => photo(`p${n}${i}.png`)));
  await A.locator('.img-row li').nth(3).waitFor({ timeout: 12000 });
  await A.locator('.composer textarea').fill(`pages ${n}`); await A.keyboard.press('Enter');
  await A.locator('.msg.assistant').nth(n - 1).getByText('Images received').waitFor({ timeout: 12000 }); await done(A);
}
await settings(A);
await A.getByRole('button', { name: 'Turn on sync' }).click();
const code = (await A.getByLabel('Sync code').innerText()).trim();
await A.getByText(/Sync is on; last sync/).waitFor({ timeout: 12000 });
assert.equal(await A.getByText('too large to sync').count(), 0);
assert.equal(boxes().length, 1);
await A.keyboard.press('Escape');

const B = await device(390, 844);
await settings(B);
await B.getByRole('button', { name: 'I have a code from another device' }).click();
const field = B.getByLabel(/Sync code from your other device/);
await field.fill(code.slice(0, 7) + (code[7] === 'a' ? 'b' : 'a') + code.slice(8));
await B.getByRole('button', { name: 'Join and sync' }).click();
await B.getByText('No synced copy was found for this code').waitFor({ timeout: 10000 });
await B.screenshot({ path: `${out}/sync-wrong-code-mobile.png`, caret: 'initial' });
assert.equal(boxes().length, 1, 'a wrong code made a mailbox');
await field.fill(code);
await B.getByRole('button', { name: 'Join and sync' }).click();
await B.getByText(/Sync is on; last sync/).waitFor({ timeout: 12000 });
await B.keyboard.press('Escape');
await drawer(B);
await B.locator('.history .hist').filter({ hasText: 'pages 1' }).first().click();
await B.locator('.msg-image img').nth(3).waitFor({ timeout: 10000 });
const pics = (p) => p.locator('.msg-image img').evaluateAll((l) => l.map((i) => i.src));
assert.deepEqual(await pics(B), await pics(A));

// a rename is a small upload now: the pictures stay where they are
let sent = 0; A.on('request', (r) => { sent += r.postDataBuffer()?.length ?? 0; });
await A.locator('.hrow').first().hover();
await A.getByRole('button', { name: /^Options for pages 1/ }).click();
await A.getByRole('menuitem', { name: /Pin/ }).click();
await settings(A); await A.getByRole('button', { name: 'Sync now' }).click();
await A.getByRole('button', { name: 'Sync now' }).waitFor({ timeout: 12000 });
assert.ok(sent > 0 && sent < 400_000, `${sent} bytes for a pin`);
await A.keyboard.press('Escape');

// sync off, copy deleted, while an automatic round is on its way
let slow = false, inFlight = 0;
await A.route('**/*', async (r) => { if (slow && r.request().method() === 'POST') { inFlight++; await new Promise((ok) => setTimeout(ok, 2500)); } await r.continue().catch(() => {}); });
await settings(A);
slow = true;
await A.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
for (let i = 0; i < 100 && !inFlight; i++) await A.waitForTimeout(100);
const started = inFlight > 0;
await A.getByRole('button', { name: 'Turn off and delete the synced copy' }).click();
await A.getByRole('button', { name: 'Turn on sync' }).waitFor({ timeout: 12000 });
slow = false;
await A.waitForTimeout(6000);
assert.equal(boxes().length, 0, 'the deleted copy came back');
await A.keyboard.press('Escape'); await settings(A);
await A.getByRole('button', { name: 'Turn on sync' }).waitFor();
assert.deepEqual(errors, []);
console.log(JSON.stringify({ ok: true, bytesForPin: sent, roundRunningAtOff: started }));
await b.close();
