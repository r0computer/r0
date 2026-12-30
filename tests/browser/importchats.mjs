// U-import (demo stack): a ChatGPT export of 1,000 chats as a .zip, read in the browser, added to the encrypted vault,
// opened, continued with a new answer; importing again adds nothing; nothing of the file goes over the network.
// usage: node tests/browser/importchats.mjs <app url> <out dir>     R0_BROWSER=webkit R0_DEVICE=iphone for Safari
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { settingsPage } from './_acct.mjs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-import'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const N = 1000, T = 1750000000;
const chat = (i) => {
  const m = (role, text, t) => ({ author: { role }, recipient: 'all', create_time: t, content: { content_type: 'text', parts: [text] } });
  const t = T + i * 3600, list = [m('user', `Question ${i} about marmalade`, t), m('assistant', `Answer ${i}: ${'orange peel and sugar. '.repeat(40)}`, t + 5)];
  return { conversation_id: 'c' + i, title: `Imported ${i}`, create_time: t, update_time: t + 5, current_node: 'b', mapping: { a: { message: list[0], parent: null, children: ['b'] }, b: { message: list[1], parent: 'a', children: [] } } };
};
const raw = Buffer.from(JSON.stringify(Array.from({ length: N }, (_, i) => chat(i)))), d = deflateRawSync(raw), name = Buffer.from('conversations.json');
const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt16LE(name.length, 26);
const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(name.length, 28);
const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + name.length, 12); e.writeUInt32LE(30 + name.length + d.length, 16);
const file = `${out}/export.zip`; fs.writeFileSync(file, Buffer.concat([h, name, d, c, name, e]));

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (x) => errors.push(String(x))); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await p.goto(url);
await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
const settings = async () => { await settingsPage(p, 'Back up, restore, import'); // APP-look: Settings > Back up, restore, import
  await p.getByRole('button', { name: 'Import from ChatGPT or Claude' }).click(); };
await settings();
// the app's own free-credit claim at start is not part of the import: wait for it before counting requests
await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 });
const posted = []; p.on('request', (r) => { if (r.method() === 'POST') posted.push(r.url()); });
const pick = (f) => p.getByLabel('Choose export file').setInputFiles(f);
fs.writeFileSync(`${out}/wrong.json`, '{"a":1}');
await pick(`${out}/wrong.json`);
await p.getByText(/not a data export from ChatGPT or Claude/).waitFor({ timeout: 5000 });
await pick(file);
await p.getByText(`${N} chats from ChatGPT.`).waitFor({ timeout: 20000 });
await p.screenshot({ path: `${out}/import-found-mobile.png`, caret: 'initial' });
const t0 = Date.now();
await p.getByRole('button', { name: `Add ${N} chats` }).click();
await p.getByText(`${N} chats added to the folder "From ChatGPT"`).waitFor({ timeout: 60000 });
const addMs = Date.now() - t0;
await pick(file);
await p.getByRole('button', { name: `Add ${N} chats` }).click();
await p.getByText(`0 chats added; ${N} already here`).waitFor({ timeout: 20000 });
assert.deepEqual(posted, [], 'something was sent during the import');
await p.screenshot({ path: `${out}/import-done-mobile.png`, caret: 'initial' });
// kept over a reload, found by search, opened, marked, continued
await p.reload();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await p.getByRole('button', { name: 'Menu', exact: true }).click();
await p.locator('.history').getByText('From ChatGPT').first().waitFor({ timeout: 10000 });
await p.screenshot({ path: `${out}/import-list-mobile.png`, caret: 'initial' });
await p.getByPlaceholder(/Search/).first().fill('Question 777 ');
await p.locator('.drawer').getByText('Imported 777').first().click();
await p.getByText(/From ChatGPT, imported on \d{4}-\d\d-\d\d\. Not checked by r0\./).waitFor({ timeout: 10000 });
await p.screenshot({ path: `${out}/import-chat-mobile.png`, caret: 'initial' });
assert.equal(await p.locator('.imported').count(), 1);
await p.locator('textarea').fill('And lemons?');
await p.locator('.send').click();
await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
await p.waitForFunction(() => document.querySelectorAll('.imported').length === 1 && [...document.querySelectorAll('button')].filter((x) => /^Copy answer/.test(x.getAttribute('aria-label') ?? '')).length === 2, null, { timeout: 30000 });
assert.deepEqual(errors, []);
console.log(JSON.stringify({ ok: true, chats: N, addMs }));
await b.close();
