// Item 32: an answer's raw attestation evidence is kept in the vault, can be downloaded from the answer's checks,
// and the verify page redoes the check from the file. Incognito answers keep none.
// usage: node tests/browser/evidence.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('textarea').fill('Short test for evidence');
await p.locator('.send').click();
await p.locator('.meta button.link').first().waitFor({ timeout: 40000 });
await p.locator('.vtoggle').last().click();
await p.getByText('Download attestation evidence').waitFor({ timeout: 10000 });
await p.locator('.evidence').scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/evidence-panel.png`, fullPage: false });
const dl = p.waitForEvent('download');
await p.getByText('Download attestation evidence').click();
const file = await (await dl).path();
const ev = JSON.parse(fs.readFileSync(file, 'utf8'));
if (ev.kind !== 'r0-attestation-evidence' || !/^[0-9a-f]{64}$/.test(ev.nonce)) fail('bad evidence file');
if (JSON.stringify(ev).includes('Short test for evidence')) fail('evidence contains chat text');
await p.goto(url + '#/verify');
await p.locator('textarea.paste').evaluate((el) => { el.closest('details').open = true; });
await p.locator('textarea.paste').fill(JSON.stringify(ev));
await p.locator('textarea.paste').dispatchEvent('change');
await p.getByText(/Evidence checks out|Evidence failed/).waitFor({ timeout: 30000 });
const t = await p.locator('.evidence-result').innerText();
if (!/Evidence checks out/.test(t)) fail('replay failed: ' + t);
await p.locator('.evidence-result').scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/evidence-verify.png`, fullPage: true });
// a changed file fails
const bad = { ...ev, nonce: 'ab'.repeat(32) };
await p.locator('textarea.paste').fill(JSON.stringify(bad));
await p.locator('textarea.paste').dispatchEvent('change');
await p.getByText('Evidence failed a check').waitFor({ timeout: 30000 });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, format: ev.format, model: ev.model, bytes: JSON.stringify(ev).length }));
await b.close();
