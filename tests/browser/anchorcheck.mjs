// C1: the answer's "Onchain anchor" line is checked only on request ("Check on Base"); the request goes through the
// relay. On the demo stack (no public chain) it ends amber/red with a plain sentence and no Basescan link; on a
// chain where the batch is anchored it ends green with the Basescan link.
// usage: node tests/browser/anchorcheck.mjs <app url> <out dir>
import { showChecks } from './_look.mjs';
import { chromium } from './_browser.mjs';
import { receiptDetails } from './_acct.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
const proofReqs = [];
p.on('request', (r) => { if (/receipts\/(proof|batches)/.test(r.url())) proofReqs.push(r.url()); });
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('textarea').fill('Short test for the anchor line');
await p.locator('.send').click();
await p.locator('.msg.assistant .receipt-act').first().waitFor({ timeout: 40000 }); // APP-look: the answer's Receipt
await showChecks(p); // APP-look: More > Show checks
const row = p.locator('.vrows li').filter({ hasText: 'Onchain anchor' });
await row.waitFor({ timeout: 10000 });
if (!/Not checked yet/.test(await row.innerText())) fail('anchor line should start unchecked: ' + await row.innerText());
await p.waitForTimeout(500);
if (proofReqs.length) fail('opening the checks asked for a proof without a tap: ' + proofReqs[0]);
await row.getByRole('button', { name: 'Check on Base' }).click();
await p.waitForFunction(() => { const li = [...document.querySelectorAll('.vrows li')].find((x) => x.textContent.includes('Onchain anchor')); return li && !/Not checked yet|Checking Base/.test(li.textContent); }, null, { timeout: 60000 });
const t = await row.innerText();
const cls = await row.getAttribute('class');
const link = await row.locator('a', { hasText: 'Basescan' }).count();
if (cls === 'pass' && !link) fail('green anchor line without a Basescan link');
if (cls !== 'pass' && link) fail('Basescan link on a line that did not pass');
if (cls === 'skip') fail('anchor line still grey after the check: ' + t);
await row.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/anchor-line.png`, fullPage: false, caret: 'initial' });
// X2: r0 is asked for the list that is the same for everyone, never for this receipt; the receipt sheet has the button too.
if (!proofReqs.length || proofReqs.some((u) => !/\/receipts\/batches\?chain=(8453|84532)$/.test(u))) fail('requests: ' + proofReqs.join(' '));
await p.locator('.msg.assistant .receipt-act').last().click(); // APP-look: Receipt in the answer's row
const sheet = p.getByRole('dialog', { name: 'Answer receipt' });
await sheet.waitFor();
await receiptDetails(p); // APP-look: Check on Base, the downloads and the proof link stand behind the receipt's Details
await sheet.getByRole('button', { name: 'Check on Base' }).click();
await sheet.locator('.on-base .callout').waitFor({ timeout: 30000 });
const words = await sheet.locator('.on-base').innerText();
if (!/Not anchored yet \(next batch in about \d+ min\)/.test(words)) fail('sheet says: ' + words);
const [dl] = await Promise.all([p.waitForEvent('download'), sheet.getByRole('button', { name: /hashes only/ }).click()]);
const file = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
if (file.format !== 2 || file.salt || file.content) fail('shareable file: ' + Object.keys(file));
// NIGHT-1: "Check on proof.r0.computer" carries the same shareable receipt after the # (no file to save and pick).
const proofLink = sheet.getByRole('link', { name: 'Check on proof.r0.computer' });
const href = await proofLink.getAttribute('href');
if (!href.startsWith('https://proof.r0.computer/check/#r=') || await proofLink.getAttribute('target') !== '_blank' || !/noreferrer/.test(await proofLink.getAttribute('rel'))) fail('proof link: ' + href.slice(0, 60));
const inLink = JSON.parse(Buffer.from(href.split('#r=')[1], 'base64url').toString());
if (JSON.stringify(inLink) !== JSON.stringify(file) || inLink.salt || inLink.content) fail('proof link holds another receipt than the shareable file');
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, status: cls, link: !!link, text: t.replace(/\s+/g, ' ').slice(0, 200) }));
await b.close();
