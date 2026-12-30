// E2E (demo stack): document chat. PDF, TXT and MD are read in the browser; a unique marker in each file must never
// appear in any request the page makes (only OHTTP ciphertext leaves). Also: drag and drop, bad files, chip text.
// Usage: node tests/browser/docs.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-docs';
fs.mkdirSync(out, { recursive: true });

/** Minimal valid one-page PDF with the given text (Helvetica, uncompressed), correct xref offsets. */
function pdf(text) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 12 Tf 72 720 Td (${text.replace(/[()\\]/g, '\\$&')}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let body = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 820 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
const bodies = [];
p.on('request', (r) => { const d = r.postDataBuffer(); bodies.push({ url: r.url(), body: d ? d.toString('latin1') : '', q: r.url() }); });
const r = {};
const waitIdle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });

await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });

const files = [
  { name: 'report.pdf', mimeType: 'application/pdf', buffer: pdf('Quarterly numbers R0PDFMARKER7731 are confidential') , marker: 'R0PDFMARKER7731' },
  { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('plain text R0TXTMARKER5512 here'), marker: 'R0TXTMARKER5512' },
  { name: 'readme.md', mimeType: '', buffer: Buffer.from('# Title\n\nmarkdown R0MDMARKER9043 body'), marker: 'R0MDMARKER9043' },
  { name: 'report.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: fs.readFileSync(new URL('../../packages/app/test/fixtures/report.docx', import.meta.url)), marker: 'Revenue rose by' },
  { name: 'budget.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: fs.readFileSync(new URL('../../packages/app/test/fixtures/book.xlsx', import.meta.url)), marker: 'Rent in' },
  { name: 'excel.csv', mimeType: 'text/csv', buffer: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('R0CSVMARKER6120;42', 'utf16le')]), marker: 'R0CSVMARKER6120' },
];
for (const f of files) {
  await p.keyboard.press('Control+Shift+O');
  await p.locator('input[type=file]').setInputFiles({ name: f.name, mimeType: f.mimeType, buffer: f.buffer });
  await p.locator('.doc-chip', { hasText: f.name }).waitFor({ timeout: 15000 });
  if (f.name.endsWith('.pdf')) { assert.match(await p.locator('.doc-chip', { hasText: f.name }).innerText(), /1 page/); await p.screenshot({ path: `${out}/15-doc-attached-desktop.png` }); }
  if (f.name.endsWith('.docx')) {
    assert.match(await p.locator('.composer').innerText(), /Removed \d+ hidden characters \([^)]*marked as hidden in Word/);
    await p.screenshot({ path: `${out}/17-docx-attached.png`, caret: 'initial' });
  }
  if (f.name.endsWith('.xlsx')) {
    assert.match(await p.locator('.doc-chip', { hasText: f.name }).innerText(), /1 sheet/);
    assert.match(await p.locator('.composer').innerText(), /Removed \d+ hidden characters \([^)]*white text/);
    await p.screenshot({ path: `${out}/18-xlsx-attached.png`, caret: 'initial' });
  }
  if (f.name === 'excel.csv') assert.match(await p.locator('.doc-chip', { hasText: f.name }).innerText(), /read as UTF-16/);
  await p.locator('textarea').fill('What does the file say?');
  await p.keyboard.press('Enter');
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  await waitIdle();
  assert.match(await p.locator('.msg.assistant').last().innerText(), /attached document/);
  assert.equal(await p.locator('.msg.user .doc', { hasText: f.name }).count(), 1);
}
await p.screenshot({ path: `${out}/16-doc-answer-desktop.png` });

// drag and drop onto the composer
await p.keyboard.press('Control+Shift+O');
const dt = await p.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(['dropped R0DROPMARKER4471 text'], 'dropped.txt', { type: 'text/plain' })); return d; });
await p.locator('.composer').dispatchEvent('dragenter', { dataTransfer: dt });
await p.locator('.composer').dispatchEvent('drop', { dataTransfer: dt });
await p.locator('.doc-chip', { hasText: 'dropped.txt' }).waitFor({ timeout: 5000 });
files.push({ marker: 'R0DROPMARKER4471' });
r.drop = 'ok';
await p.getByRole('button', { name: 'Remove document' }).click();

// bad inputs: fake PDF, unsupported type, too large
await p.locator('input[type=file]').setInputFiles({ name: 'fake.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf at all') });
await p.locator('.toast').filter({ hasText: /not a valid PDF/ }).waitFor({ timeout: 5000 });
await p.locator('input[type=file]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
// NIGHT-1e: a picture for a model that does not read images waits in a notice with a one-tap switch (it was a toast)
await p.locator('.img-else').filter({ hasText: /does not read images/ }).waitFor({ timeout: 5000 });
await p.locator('.img-else .link', { hasText: /Not now|Close/ }).click();
await p.locator('input[type=file]').setInputFiles({ name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.alloc(2_100_000, 97) });
await p.locator('.toast').filter({ hasText: /too large/ }).waitFor({ timeout: 5000 });
r.badFiles = 'ok';

// privacy: no marker in any request URL or body
for (const f of files) {
  const leak = bodies.find((x) => x.body.includes(f.marker) || x.url.includes(f.marker));
  assert.equal(leak, undefined, `${f.marker} leaked in ${leak?.url}`);
}
r.requestsChecked = bodies.length;
r.relayRequests = bodies.filter((x) => x.url.includes('/api/relay')).length;
console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
