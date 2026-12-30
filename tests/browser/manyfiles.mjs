// U-manyfiles (demo stack): several documents in one message. Picked and dropped files are all attached (up to 5, the
// rest named), Send waits while a file is read and reading can be stopped, the guard names the files, hidden text is
// told per file, all of them reach the model once, and they are still there after a reload and in an edit. No file's
// text leaves the page in the clear. usage: node tests/browser/manyfiles.mjs <app url> <out dir>
import { ownActions } from './_look.mjs';
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-manyfiles'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const txt = (name, text, mimeType = 'text/plain') => ({ name, mimeType, buffer: Buffer.from(text) });
await Promise.all([['mobile', 390, 844], ['desktop', 1280, 820]].map(async ([size, width, height]) => {
  const p = await b.newPage({ viewport: { width, height }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const errors = []; p.on('pageerror', (x) => errors.push(String(x))); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const sent = []; p.on('request', (r) => { sent.push(r.url() + (r.postDataBuffer()?.toString('latin1') ?? '')); });
  // a file named slow* takes until window.__go() to read
  await p.addInitScript(() => { const real = Blob.prototype.arrayBuffer; const gate = new Promise((ok) => { window.__go = ok; }); File.prototype.arrayBuffer = async function () { if (this.name.startsWith('slow')) await gate; return real.call(this); }; });
  await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const pick = (files) => p.locator('.composer input[type=file]').setInputFiles(files);
  const names = () => p.locator('.doc-chip b').allInnerTexts();
  const idle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
  const box = p.locator('.composer textarea');

  // Send waits for a file that is still being read, and reading can be stopped
  await box.fill('what is in it');
  await pick([txt('fast.txt', 'R0MARKERFAST'), txt('slow.txt', 'R0MARKERSLOW')]);
  await p.locator('.doc-reading').getByText('slow.txt').waitFor();
  assert.ok(await p.locator('.send').isDisabled(), 'Send is on while a file is being read');
  await box.press('Enter');
  await p.locator('.toast').getByText('Still reading slow.txt').waitFor();
  assert.equal(await p.locator('.msg').count(), 0);
  await p.getByRole('button', { name: 'Stop reading' }).click();
  await p.locator('.doc-reading').waitFor({ state: 'detached' });
  assert.ok(await p.locator('.send').isEnabled());
  await p.evaluate(() => window.__go()); await p.waitForTimeout(200);
  assert.deepEqual(await names(), ['fast.txt'], 'a file whose reading was stopped came back');
  await p.getByRole('button', { name: 'Remove document' }).click();

  // several at once; a bad one is named and does not take the others along; the same file twice is one
  await pick([txt('plan.md', 'R0MARKERONE plan <!-- R0HIDDENWORD secret note -->', 'text/markdown'), txt('old.doc', 'x', 'application/msword'), txt('prices.csv', 'item,price\nR0MARKERTWO,5')]);
  await p.locator('.doc-chip', { hasText: 'prices.csv' }).waitFor();
  assert.match(await p.locator('.toast').innerText(), /old\.doc: This format cannot be read yet/);
  await pick([txt('prices.csv', 'item,price\nR0MARKERTWO,5')]);
  await pick([txt('mail.txt', 'write to jane.doe@example.org R0MARKERTHREE')]);
  await p.locator('.doc-chip', { hasText: 'mail.txt' }).waitFor();
  assert.deepEqual(await names(), ['plan.md', 'prices.csv', 'mail.txt']);
  assert.match(await p.locator('.hidden-text').innerText(), /hidden characters? from plan\.md/);
  await pick(['4', '5', '6', '7'].map((n) => txt(`n${n}.txt`, `R0MARKERN${n}`)));
  await p.locator('.toast').getByText('Not attached: n6.txt, n7.txt. A message can hold 5 documents and 4 images.').waitFor();
  assert.equal((await names()).length, 5);
  await p.screenshot({ path: `${out}/manyfiles-composer-${size}.png`, caret: 'initial' });
  const see = await p.evaluate(() => { const r = document.querySelector('.composer textarea').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; });
  assert.ok(see, 'the message box is out of sight with five documents');
  await p.getByRole('button', { name: 'Remove document n4.txt' }).click(); await p.getByRole('button', { name: 'Remove document n5.txt' }).click();

  // the guard removes only the files it is about
  await box.fill('compare these files'); await box.press('Enter');
  await p.locator('.guard').getByText('The attached document looks like it contains:').waitFor();
  await p.locator('.guard').getByRole('button', { name: 'Remove document' }).click();
  assert.deepEqual(await names(), ['plan.md', 'prices.csv']);
  await pick([txt('last.txt', 'R0MARKERFOUR')]); await p.locator('.doc-chip', { hasText: 'last.txt' }).waitFor();
  await box.press('Enter');
  await p.locator('.msg.assistant').getByText('Your message had 3 words and 3 attached documents').waitFor({ timeout: 30000 });
  await idle();
  const shown = async () => (await p.locator('.msg.user .doc').allInnerTexts()).map((t) => t.split(/\s/)[0]);
  assert.deepEqual(await shown(), ['plan.md', 'prices.csv', 'last.txt']);
  await p.screenshot({ path: `${out}/manyfiles-chat-${size}.png`, caret: 'initial' });

  // stored, and given back when the message is edited
  await p.waitForTimeout(500); await p.reload();
  await p.locator('.msg.user .doc').first().waitFor({ timeout: 30000 });
  assert.deepEqual(await shown(), ['plan.md', 'prices.csv', 'last.txt'], 'after a reload');
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await ownActions(p); await p.getByRole('button', { name: 'Edit your last message' }).click(); // APP-look: shown on hover
  await p.locator('.doc-chip', { hasText: 'last.txt' }).waitFor();
  assert.deepEqual(await names(), ['plan.md', 'prices.csv', 'last.txt'], 'in the edit');
  await p.getByRole('button', { name: 'Remove document prices.csv' }).click();
  await p.waitForTimeout(150); await box.press('Enter');
  await p.locator('.msg.assistant').getByText('and 2 attached documents').waitFor({ timeout: 30000 });
  await idle();
  assert.ok(!sent.some((x) => /R0MARKER|R0HIDDENWORD/.test(x)), 'text of a file left the page readable');
  assert.equal(await p.locator('.page-watch').count(), 0);
  assert.deepEqual(errors, []);
  await p.close();
}));
console.log(JSON.stringify({ ok: true }));
await b.close();
