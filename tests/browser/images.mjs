// P2 (demo stack): grouped model picker with tags, and image input. A PNG carrying a text chunk is attached to a
// model that reads images; the app re-draws it as a JPEG on the device (the chunk is gone), the simulated enclave
// reports the SHA-256 of the image it received inside the encrypted body, and it matches the one the app shows and the
// receipt records. A model that does not read images refuses the attachment.
// usage: node tests/browser/images.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { receiptDetails } from './_acct.mjs';
import { deflateSync } from 'node:zlib';
import { readFileSync, mkdirSync } from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-images'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });

// A 300x200 PNG with a tEXt chunk standing in for camera/location metadata.
function crc32(b) { let c, crc = 0xffffffff; for (const x of b) { c = (crc ^ x) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); }
const W = 300, H = 200;
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = y * (W * 3 + 1) + 1 + x * 3; raw[o] = x % 256; raw[o + 1] = y; raw[o + 2] = 120; }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('tEXt', Buffer.from('GPS\0R0PROBEGPS 52.52N 13.40E')), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
const file = { name: 'photo.png', mimeType: 'image/png', buffer: png };

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
let relayed = 0, sawProbe = false;
p.on('request', (r) => { const d = r.postDataBuffer(); if (!d) return; relayed += d.length; if (d.includes(Buffer.from('R0PROBEGPS')) || d.includes(Buffer.from('data:image'))) sawProbe = true; });
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });

// 1. The first model does not read images: the attachment is refused with a pointer to the tag.
await p.locator('input[type=file]').first().setInputFiles(file);
await p.getByText(/does not read images/).first().waitFor({ timeout: 10000 });
if (await p.locator('.img-chip').count()) await fail('image accepted by a model that does not read images');

// 2. Picker: tags (the demo has one family, so no group headers).
await p.locator('.model-btn').click();
await p.locator('.picker-list').waitFor();
const groups = await p.locator('.picker-group').allInnerTexts();
if (groups.length) await fail('one family should show no group headers: ' + groups); // several families: unit test
const qwen = p.locator('.picker-opt', { hasText: 'Demo model 2' });
if (!(await qwen.locator('.tag.img').count())) await fail('no "Reads images" tag');
if (!/32k context/.test(await qwen.innerText())) await fail('no context tag');
await p.screenshot({ path: `${out}/picker-groups-desktop.png`, caret: 'initial' });
await qwen.click();

// 3. Attach to the image model, send, compare hashes.
await p.locator('input[type=file]').first().setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
await p.getByText(/could not be read in this browser/).first().waitFor({ timeout: 10000 });
await p.locator('input[type=file]').first().setInputFiles(file);
await p.locator('.img-chip').waitFor({ timeout: 10000 });
const chip = await p.locator('.img-chip').innerText();
if (!/300×200/.test(chip) || !/removes location and camera data/.test(chip)) await fail('chip text: ' + chip);
await p.locator('textarea').fill('what is in this picture');
await p.screenshot({ path: `${out}/image-attached-desktop.png`, caret: 'initial' });
const before = relayed;
await p.locator('.send').click();
const ans = p.locator('.msg.assistant').first();
await ans.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
const t = await ans.innerText();
const got = /Images received: (\d+) bytes, sha256 ([0-9a-f]{64})/.exec(t);
if (!got) await fail('enclave did not receive the image: ' + t.slice(0, 400));
if (relayed - before < Number(got[1])) await fail('request smaller than the image');
if (sawProbe) await fail('image or its metadata visible in plain text on the wire');
const shown = await p.locator('.msg-image img').getAttribute('src');
if (!shown?.startsWith('data:image/jpeg;base64,')) await fail('message image not shown');
const sent = Buffer.from(shown.split(',')[1], 'base64');
if (sent.includes(Buffer.from('R0PROBEGPS'))) await fail('metadata survived re-encoding');
const { createHash } = await import('node:crypto');
const h = createHash('sha256').update(sent).digest('hex');
if (h !== got[2]) await fail(`hash mismatch app ${h} enclave ${got[2]}`);
await p.screenshot({ path: `${out}/image-answer-desktop.png`, caret: 'initial' });

// 4. Receipt records the reference, not the pixels.
await p.locator('.msg.assistant .receipt-act').first().click(); // APP-look: Receipt in the answer's row
await receiptDetails(p); // APP-look: the downloads stand behind Details
const dl = p.waitForEvent('download');
await p.getByText('Download receipt with conversation').click();
const rec = JSON.parse(readFileSync(await (await dl).path(), 'utf8'));
const um = rec.content.messages.find((m) => m.role === 'user');
if (typeof um.content !== 'string' || !um.content.includes(`sha256 ${h}`) || um.content.includes('base64')) await fail('receipt content: ' + JSON.stringify(um).slice(0, 300));
// APP-look: at this width the receipt is a column beside the chat that stays open while reading; close it with its cross
if (await p.locator('.receipt-col').count()) await p.getByRole('button', { name: 'Close receipt' }).click(); else await p.keyboard.press('Escape');

// 5. Mobile layout.
await p.setViewportSize({ width: 390, height: 844 });
await p.waitForTimeout(800); // the sidebar turns into a closed drawer with a transition
await p.screenshot({ path: `${out}/image-answer-mobile.png`, caret: 'initial' });
await p.locator('.model-btn').click();
await p.screenshot({ path: `${out}/picker-groups-mobile.png`, caret: 'initial' });
await p.keyboard.press('Escape');
if ((await p.locator('body').innerText()).includes('most likely a browser')) await fail('page watch raised a warning (false alarm)');
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, groups, bytes: Number(got[1]), sha256: h }));
await b.close();
