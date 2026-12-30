// Item 38: a chat's menu offers its audit file (every answer's receipt + kept evidence, no chat text); the verify
// page checks every answer.
// usage: node tests/browser/audit.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const title = 'Audit test kestrel-mango';
for (const t of [title, 'second question for the audit']) {
  await p.locator('textarea').fill(t);
  await p.locator('.send').click();
  // APP-look: an answer whose receipt has come shows "Receipt. <state>" in its row
  await p.waitForFunction((n) => document.querySelectorAll('.receipt-act[aria-label^="Receipt."]').length >= n, t === title ? 1 : 2, { timeout: 40000 });
}
const row = p.locator('.hrow').filter({ hasText: title }).first();
await row.hover();
await row.getByRole('button', { name: `Options for ${title}` }).click();
await p.screenshot({ path: `${out}/audit-menu.png`, caret: 'initial' }); // caret 'initial': the default caret hiding changes the page, the page watch sees it
// U-export: the readable copy holds the words, under the chat's name
const td = p.waitForEvent('download');
await p.getByRole('menuitem', { name: 'Save as text' }).click();
const md = await td, mdText = fs.readFileSync(await md.path(), 'utf8');
if (!/\.md$/.test(md.suggestedFilename()) || !mdText.includes('kestrel-mango') || !/## Answer: /.test(mdText)) fail('readable copy: ' + md.suggestedFilename() + mdText.slice(0, 200));
await row.hover();
await row.getByRole('button', { name: `Options for ${title}` }).click();
const dl = p.waitForEvent('download');
await p.getByRole('menuitem', { name: 'Download audit file' }).click();
const text = fs.readFileSync(await (await dl).path(), 'utf8');
const cp = JSON.parse(text);
if (cp.kind !== 'r0-chat-proof' || cp.answers.length !== 2) fail('bad audit file: ' + text.slice(0, 200));
if (text.includes('kestrel-mango')) fail('audit file contains chat text');
await p.goto(url + '#/verify');
await p.locator('.page-rows').getByRole('button', { name: 'Paste it instead' }).click(); // APP-rest: the paste box is behind a row
await p.locator('textarea.paste').fill(text);
await p.locator('textarea.paste').dispatchEvent('change');
await p.getByText(/All 2 answers (check out|pass)|answers failed a check/).waitFor({ timeout: 60000 });
const res = await p.locator('.audit-result').innerText();
if (!/All 2 answers pass, 2 with warnings/.test(res)) fail('audit result (demo answers carry warnings): ' + res.slice(0, 200));
await p.locator('.audit-list details').first().evaluate((el) => { el.open = true; });
await p.screenshot({ path: `${out}/audit-verify.png`, fullPage: true });
// Item 51: an answer whose evidence was not kept is counted as receipt only in the summary.
const partial = JSON.parse(text); delete partial.answers[1].nonce;
await p.goto(url + '#/verify'); await p.reload();
await p.locator('.page-rows').getByRole('button', { name: 'Paste it instead' }).click(); // APP-rest: the paste box is behind a row
await p.locator('textarea.paste').fill(JSON.stringify(partial));
await p.locator('textarea.paste').dispatchEvent('change');
await p.getByText(/All 2 answers pass/).waitFor({ timeout: 60000 });
const res2 = await p.locator('.audit-result').innerText();
if (!/All 2 answers pass, 2 with warnings\.\s+1 answer was checked by receipt only, because the attestation evidence was not kept\./.test(res2) || !/receipt only: evidence not kept/.test(res2)) fail('receipt-only summary: ' + res2.slice(0, 300));
await p.screenshot({ path: `${out}/audit-receipt-only.png` });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, answers: cp.answers.length, evidence: Object.keys(cp.evidence).length }));
await b.close();
