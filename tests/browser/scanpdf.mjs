// U-scanpdf (demo stack): a scanned PDF (pictures only) goes as pictures of its pages to a model that reads images: a
// JPEG scan with a blank page, and a fax-coded one whose decoder is loaded on demand. Another model refuses it and says
// what to do. A PDF with text says which pages gave none. No request carries a page in the clear.
// usage: node tests/browser/scanpdf.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-scanpdf'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });

/** pages: 'blank' | { text } | { filter, data, w, h, bits, parms } */
function pdf(pages) {
  const parts = [Buffer.from('%PDF-1.4\n')], at = []; let n = 0;
  const len = () => parts.reduce((s, p) => s + p.length, 0);
  const obj = (head, stream) => { at[++n] = len(); parts.push(Buffer.from(`${n} 0 obj\n${head}\n`), ...(stream ? [Buffer.from('stream\n'), stream, Buffer.from('\nendstream\n')] : []), Buffer.from('endobj\n')); return n; };
  const first = 4, kids = pages.map((_, i) => first + i * 3);
  obj('<< /Type /Catalog /Pages 2 0 R >>');
  obj(`<< /Type /Pages /Count ${pages.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`);
  obj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (const p of pages) {
    const c = p === 'blank' ? '' : p.text ? `BT /F1 18 Tf 40 700 Td (${p.text}) Tj ET` : 'q 595 0 0 842 0 0 cm /I Do Q';
    obj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${n + 2} 0 R /Resources << /Font << /F1 3 0 R >> /XObject << /I ${n + 3} 0 R >> >> >>`);
    obj(`<< /Length ${c.length} >>`, Buffer.from(c));
    const im = p.data ? p : { data: Buffer.from([255]), w: 1, h: 1, bits: 8 };
    obj(`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /BitsPerComponent ${im.bits} /ColorSpace /${im.rgb ? 'DeviceRGB' : 'DeviceGray'} ${im.filter ? `/Filter /${im.filter}` : ''} ${im.parms ?? ''} /Length ${im.data.length} >>`, im.data);
  }
  const x = len();
  parts.push(Buffer.from(`xref\n0 ${n + 1}\n0000000000 65535 f \n${at.slice(1).map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer << /Size ${n + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`));
  return Buffer.concat(parts);
}
/** Group 4 fax: 64 x 80, white with a black bar (columns 16 to 31) from line 20 on. */
function fax() {
  const W = 64, H = 80; let bits = '';
  for (let y = 0; y < H; y++) bits += y < 20 ? '1' : y === 20 ? '001' + '101010' /* 16 white */ + '0000010111' /* 16 black */ + '1' : '111';
  bits += '000000000001000000000001';
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  return { filter: 'CCITTFaxDecode', parms: `/DecodeParms << /K -1 /Columns ${W} /Rows ${H} >>`, data: Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2))), w: W, h: H, bits: 1 };
}

const b = await chromium.launch();
await Promise.all([['mobile', 390, 844], ['desktop', 1280, 820]].map(async ([size, width, height]) => {
  const p = await b.newPage({ viewport: { width, height }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  p.setDefaultTimeout(15000);
  const errors = []; p.on('pageerror', (x) => errors.push(String(x))); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const asked = []; let clear = false; p.on('request', (r) => { asked.push(r.url()); if (r.postDataBuffer()?.includes(Buffer.from('/9j/'))) clear = true; });
  await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const jpeg = Buffer.from(await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 620; c.height = 877; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 620, 877); g.fillStyle = '#111'; g.font = '28px sans-serif'; for (let i = 0; i < 20; i++) g.fillText('Scanned line number ' + i, 40, 60 + i * 38); return c.toDataURL('image/jpeg', 0.8).split(',')[1]; }), 'base64');
  const scan = { filter: 'DCTDecode', data: jpeg, w: 620, h: 877, bits: 8, rgb: true };
  const pick = (name, buffer) => p.locator('.composer input[type=file]').setInputFiles([{ name, mimeType: 'application/pdf', buffer }]);
  const chips = p.locator('.composer').getByRole('button', { name: /^Remove image/ });

  // a model that does not read images: a plain reason and what to do
  await pick('letter.pdf', pdf([scan]));
  await p.locator('.toast').getByText(/holds no text: it is probably a scan.*Pick a model tagged "Reads images"/).waitFor();
  assert.equal(await chips.count(), 0);
  // text on one page, a scan on the other: said in the chip
  await pick('mixed.pdf', pdf([{ text: 'Typed page' }, scan]));
  await p.locator('.doc-chip').getByText(/2 pages .* no text on page 2/).waitFor();
  await p.getByRole('button', { name: 'Remove document' }).click();

  await p.locator('.model-btn').click();
  await p.locator('.picker-opt', { hasText: 'Demo model 2' }).click();
  assert.ok(!asked.some((u) => /\.wasm/.test(u)), 'a decoder was loaded before it was needed');
  await pick('letter.pdf', pdf([scan, 'blank', scan, scan, scan, scan]));
  await p.locator('.toast').getByText(/letter\.pdf is a scan: pages 1, 3, 4 and 5 of 6 are attached as pictures\. For the others/).waitFor();
  assert.equal(await chips.count(), 4);
  assert.match(await p.locator('.img-chip .img-name').nth(1).innerText(), /letter\.pdf, page 3/);
  await p.screenshot({ path: `${out}/${size}-scan.png`, caret: 'initial' });
  await pick('more.pdf', pdf([scan]));
  await p.locator('.toast').getByText(/A message can hold 4; remove one first/).waitFor();
  while (await chips.count()) await chips.first().click();

  // fax coding: the decoder comes from r0's own files, and the page is not white
  await pick('fax.pdf', pdf([fax()]));
  await p.locator('.toast').getByText(/fax\.pdf is a scan: its page is attached as a picture\./).waitFor();
  assert.equal(asked.filter((u) => /jbig2[^/]*\.wasm/.test(u)).length, 1);
  assert.ok(asked.every((u) => new URL(u).origin === new URL(url).origin || /^(blob|data):/.test(u)));
  await p.locator('.composer textarea').fill('what does it say');
  await p.locator('.send').click();
  const ans = p.locator('.msg.assistant').first();
  await ans.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  assert.match(await p.locator('.msg-image figcaption').first().innerText(), /fax\.pdf, page 1/);
  assert.match(await ans.innerText(), /image/i, 'the model did not get the page');
  await p.screenshot({ path: `${out}/${size}-sent.png`, caret: 'initial' });
  assert.equal(clear, false, 'a picture left the page in the clear');
  assert.deepEqual(errors, []);
  console.log(size, 'ok');
}));
await b.close();
