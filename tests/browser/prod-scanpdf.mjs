// U-scanpdf on production, nothing sent: a fax-coded scan becomes a picture with a model that reads images (the decoder is
// served, passes its pinned hash and runs under the live CSP). usage: node tests/browser/prod-scanpdf.mjs [url] [out dir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'https://app.r0.computer/', out = '/tmp/r0-prod-scanpdf'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
let bits = ''; for (let y = 0; y < 80; y++) bits += y < 20 ? '1' : y === 20 ? '00110101000000101111' : '111';
bits += '000000000001000000000001'; bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
const img = Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2)));
const parts = [Buffer.from('%PDF-1.4\n')], at = []; const len = () => parts.reduce((s, p) => s + p.length, 0);
const obj = (h, st) => { at.push(len()); parts.push(Buffer.from(`${at.length} 0 obj\n${h}\n`), ...(st ? [Buffer.from('stream\n'), st, Buffer.from('\nendstream\n')] : []), Buffer.from('endobj\n')); };
obj('<< /Type /Catalog /Pages 2 0 R >>'); obj('<< /Type /Pages /Count 1 /Kids [3 0 R] >>');
obj('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /XObject << /I 5 0 R >> >> >>');
const c = 'q 595 0 0 842 0 0 cm /I Do Q'; obj(`<< /Length ${c.length} >>`, Buffer.from(c));
obj(`<< /Type /XObject /Subtype /Image /Width 64 /Height 80 /BitsPerComponent 1 /ColorSpace /DeviceGray /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns 64 /Rows 80 >> /Length ${img.length} >>`, img);
const x = len(); parts.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${at.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`));

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 } });
p.setDefaultTimeout(20000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e))); p.on('console', (m) => { if (m.type() === 'error' && !/429/.test(m.text())) errors.push(m.text()); });
const wasm = []; p.on('response', (r) => { if (/\.wasm/.test(r.url())) wasm.push(`${r.status()} ${new URL(r.url()).pathname}`); });
await p.goto(url);
await p.getByText('Skip intro').click(); await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge').filter({ hasText: /Verified|Partly/ }).waitFor({ timeout: 45000 });
await p.locator('.model-btn').click();
const opt = p.locator('.picker-opt').filter({ has: p.locator('.tag.img') }).first();
await opt.waitFor(); await opt.click();
await p.locator('.model-btn .tag.img, .model-btn', { hasText: /img/ }).first().waitFor({ timeout: 45000 });
await p.locator('.composer input[type=file]').setInputFiles([{ name: 'fax.pdf', mimeType: 'application/pdf', buffer: Buffer.concat(parts) }]);
await p.locator('.toast').getByText(/fax\.pdf is a scan: its page is attached as a picture\./).waitFor();
await p.locator('.img-chip').getByText('fax.pdf, page 1').waitFor();
await p.screenshot({ path: `${out}/scan.png`, caret: 'initial' });
assert.equal(await p.locator('.msg').count(), 0);
assert.deepEqual(errors, []);
console.log(JSON.stringify({ ok: true, wasm }));
await b.close();
