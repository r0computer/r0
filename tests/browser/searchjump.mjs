// U-searchjump (demo stack): a search result opens at the message that matched, with the words marked, also when that chat
// is already open; text of attached documents is searched; the mark goes when the chat goes on or another one is opened.
// usage: node tests/browser/searchjump.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-searchjump'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
await Promise.all([['mobile', 390, 844], ['desktop', 1280, 820]].map(async ([size, width, height]) => {
  const p = await b.newPage({ viewport: { width, height }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  p.setDefaultTimeout(10000); const errors = []; p.on('pageerror', (x) => errors.push(String(x))); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const box = p.locator('.composer textarea');
  let n = 0;
  const ask = async (t) => { await box.fill(t); await box.press('Enter'); await p.locator('.msg.user').nth(n++).waitFor(); await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 }); };
  const menu = async () => { if (size === 'mobile') await p.getByRole('button', { name: 'Menu', exact: true }).click(); };
  const fresh = async () => { await menu(); await p.getByRole('button', { name: 'New chat' }).first().click(); n = 0; };
  const find = async (q) => { await menu(); await p.getByLabel('Search chats on this device').fill(q); await p.locator('.hit').first().waitFor(); };
  const marks = () => p.evaluate(() => [...(CSS.highlights?.get('r0-found') ?? [])].map((r) => r.toString()));
  /** Is this message in the visible part of the list? */
  const inView = (i) => p.evaluate((i) => { const l = document.querySelector('.msgs').getBoundingClientRect(), m = document.querySelectorAll('.msgs > .msg')[i].getBoundingClientRect(); return m.bottom > l.top + 10 && m.top < l.bottom - 10; }, i);

  await ask('The Zürich pelican question');
  await p.locator('.composer input[type=file]').setInputFiles([{ name: 'lease.txt', mimeType: 'text/plain', buffer: Buffer.from('The notice period is ninetyfive days.') }]);
  await p.locator('.doc-chip').waitFor();
  await ask('Read this');
  for (const t of ['three', 'four', 'five']) await ask(t + '\nline'.repeat(12));
  await p.waitForTimeout(150);
  assert.equal(await inView(0), false, 'the chat is too short for this test');

  // the chat is open already: the result still leads to the message
  await find('zurich pelican');
  assert.match(await p.locator('.hit-snip').first().innerText(), /Zürich/);
  await p.locator('.hit').first().click();
  await p.locator('.msg.found').waitFor();
  await p.waitForTimeout(300);
  assert.ok(await inView(0), `${size}: the message that matched is not in view`);
  assert.ok(await p.locator('.msg').first().evaluate((e) => e.classList.contains('found')));
  const m = await marks();
  assert.ok(m.includes('Zürich') && m.includes('pelican'), `${size}: marked ${m}`);
  await p.screenshot({ path: `${out}/${size}-found.png`, caret: 'initial' });

  // another chat: the mark is gone; from there the text of a document is found
  if (size === 'desktop') await p.getByLabel('Search chats on this device').fill('');
  else { await menu(); await p.getByLabel('Search chats on this device').fill(''); await p.getByRole('button', { name: 'Close menu' }).click(); }
  await fresh();
  await ask('something else');
  assert.deepEqual(await marks(), []);
  await find('ninetyfive');
  assert.match(await p.locator('.hit-snip').first().innerText(), /In lease\.txt: The notice period is ninetyfive days\./);
  await p.screenshot({ path: `${out}/${size}-doc-hit.png`, caret: 'initial' });
  await p.getByLabel('Search chats on this device').press('Enter');
  await p.locator('.msg.found .doc', { hasText: 'lease.txt' }).waitFor();
  await p.waitForTimeout(300);
  assert.ok(await inView(2), `${size}: the message with the document is not in view`);
  // the list stays there: nothing pulls it back to the end
  const top = () => p.locator('.msgs').evaluate((e) => e.scrollTop);
  const t0 = await top(); await p.waitForTimeout(400); assert.equal(await top(), t0);

  // the chat goes on: no mark any more, and the end is in view
  n = 5;
  await ask('six');
  assert.equal(await p.locator('.msg.found').count(), 0);
  assert.deepEqual(await marks(), []);
  assert.ok(await inView(11));
  assert.deepEqual(errors, []);
  console.log(size, 'ok');
}));
await b.close();
