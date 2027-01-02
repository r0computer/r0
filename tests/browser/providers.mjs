// E2E (demo stack started with R0_DEMO_SECOND_PROVIDER=1): two providers. The picker shows the shared model once and
// the verification sheet names the operator; when the first
// provider fails ("#outage" makes the demo one return 503), the app checks the other provider's enclave and the same
// open model answers there, labelled; credits for the failed try come back. The How page lists the providers and
// checks the real second provider's public attestation live in the browser.
// Usage: node tests/browser/providers.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { receiptDetails, everyCheck } from './_acct.mjs';
import { pageRow } from './_look.mjs';
import { showChecks } from './_look.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { waitCredits } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-providers';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [];
const r = {};

async function open(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() }, acceptDownloads: true });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/503/.test(m.text())) errors.push(m.text()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await waitCredits(p, { min: 1 }, 30000);
  return p;
}
const credits = async (p) => Number((await p.locator('.acct-row').getAttribute('data-credits')).match(/\d+/)[0]);
const idle = (p) => p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
const pick = async (p, name) => {
  await p.locator('.model-btn').click();
  await p.locator('.picker-opt', { hasText: new RegExp(name) }).click();
};

// 5. mobile, beside the desktop run
const phone = (async () => {
const m = await open({ width: 390, height: 844 }, true);
await m.goto(url + '#/how');
const mhow = await pageRow(m, 'Providers');
const mt = mhow.locator('.pcard').filter({ hasText: 'Tinfoil' });
await mt.getByRole('button', { name: /Check attestation now/ }).click();
await mt.locator('.hw').waitFor({ timeout: 60000 });
await mt.scrollIntoViewIfNeeded();
const sw = await m.evaluate(() => document.documentElement.scrollWidth);
assert.ok(sw <= 390, 'no horizontal scroll on mobile: ' + sw);
await m.screenshot({ path: `${out}/47-how-providers-mobile.png`, fullPage: true });
r.mobile = 'ok';
})();
phone.catch(() => {}); // reported where it is awaited

const p = await open({ width: 1280, height: 820 }, false);

// 1. U-picker: the same open weights at two providers are one row; no provider names, no model ids in the picker
await p.locator('.model-btn').click();
await p.locator('.picker-list').waitFor();
await p.waitForTimeout(500);
const opts = await p.locator('.picker-opt').allInnerTexts();
assert.equal(opts.filter((t) => /^Demo model \(simulated/.test(t)).length, 1, 'one row for the shared model: ' + opts.join(' | '));
assert.ok(!opts.some((t) => /provider B|via |demo-b\/|r0-demo/.test(t)), opts.join(' | '));
for (const t of await p.locator('.picker-opt .hw-btn .sr-only').allTextContents()) assert.ok(t.length <= 24, 'short chip: ' + t);
await p.screenshot({ path: `${out}/44-picker-one-row-desktop.png` });
await p.keyboard.press('Escape');
// the verification sheet names the hardware operator and says why it was picked
// APP-look: the operator line stands on See how > Every check, one by one (a page)
await p.locator('.badge').click(); await everyCheck(p);
const sheet = p.locator('.ck-every').last();
await sheet.locator('.operator').waitFor({ timeout: 30000 });
assert.match(await sheet.locator('.operator').innerText().catch(() => ''), /Hardware operator:.*Demo provider[\s\S]*Several providers run this model/);
await p.keyboard.press('Escape');
r.picker = 'one row per model, operator in the sheet';
let c0;
const last = () => p.locator('.msg.assistant').last();

// 3. failover: provider A fails before answering -> same weights at provider B
await p.getByRole('button', { name: 'New chat' }).first().click();
await pick(p, '^Demo model \\(simulated');
await p.locator('.badge').filter({ hasText: /Demo mode/ }).waitFor({ timeout: 30000 });
await p.waitForTimeout(300);
c0 = await credits(p);
await p.locator('textarea').fill('#outage please answer anyway');
await p.keyboard.press('Control+Enter');
await idle(p);
const fo = last().locator('.failover');
await fo.waitFor({ timeout: 30000 });
assert.match(await fo.innerText(), /The first provider could not answer \(it was unavailable\), so another provider running the same open model answered/);
assert.doesNotMatch(await last().innerText(), /via Demo provider/);
assert.equal(await last().locator('.via').count(), 0);
assert.match(await last().innerText(), /simulated provider B/);
assert.equal(await last().locator('.error').count(), 0);
await p.waitForTimeout(300);
assert.equal(await credits(p), c0 - 1, 'the failed try was refunded; only provider B is paid');
await p.screenshot({ path: `${out}/45-failover-answer-desktop.png` });
// the receipt names provider B and the X-Wing key the message was sealed to
await last().getByRole('button', { name: 'Receipt' }).waitFor({ timeout: 30000 });
await last().getByRole('button', { name: 'Receipt' }).click();
await receiptDetails(p); // APP-look: the downloads stand behind Details
const dl = p.waitForEvent('download');
await p.getByText('Download receipt with conversation').click();
const receipt = JSON.parse(fs.readFileSync(await (await dl).path(), 'utf8'));
await p.keyboard.press('Escape');
assert.equal(receipt.core.provider, 'r0-demo-b');
assert.equal(receipt.core.e2eeKey.length, 2432, 'receipt names the X-Wing key the message was sealed to');
r.sealed = 'failover answered at provider B, receipt names provider B and the PQ key';
await showChecks(p, last()); // APP-look: More > Show checks
assert.match(await last().locator('.vpanel').innerText(), /, with hybrid post-quantum encryption \(X25519 \+ ML-KEM-768\)/i);
// survives reload (stored in the vault)
await p.reload();
await p.locator('.hist', { hasText: /outage/ }).click({ timeout: 20000 });
await last().locator('.failover').waitFor({ timeout: 10000 });
r.failover = 'labelled, refunded, checks shown';

// 4. How page: providers, live check of the real second provider's public attestation
await p.goto(url + '#/how');
const how = await pageRow(p, 'Providers'); // APP-rest: How it works shows rows; Providers opens its sheet
const cards = how.locator('.pcard');
assert.equal(await cards.count(), 4);
// P6b: the third real provider's public evidence, checked live in the browser (no key, no message)
const chu = cards.filter({ hasText: 'Chutes' });
await chu.getByRole('button', { name: /Check attestation now: Chutes/ }).click();
await chu.locator('.hw').waitFor({ timeout: 90000 });
const chuText = await chu.innerText();
// The provider rate-limits its evidence endpoint; then the card must say exactly that (never a pass).
if (/limiting how often its attestation can be fetched/.test(chuText)) { assert.doesNotMatch(chuText, /Verified/); r.chutes = 'provider rate limit shown'; }
else {
  assert.match(chuText, /Quote was generated just now for this request/, chuText);
  assert.match(chuText, /checked when r0 has the provider's instance list/, chuText);
  assert.match(chuText, /Partly verified/, 'never verified without the instance key: ' + chuText);
  r.chutes = (chuText.match(/VM image [0-9.]+/) ?? ['?'])[0];
}
const tin = cards.filter({ hasText: 'Tinfoil' });
assert.match(await tin.innerText(), /Attestation checkable now; answers soon/);
await tin.getByRole('button', { name: /Check attestation now: Tinfoil/ }).click();
await tin.locator('.hw').waitFor({ timeout: 60000 });
const tinText = await tin.innerText();
// Item 90: on AMD SEV-SNP the router also gets r0's AMD advisory floor; below it the badge is "Partly verified".
assert.match(tinText, /Verified|Partly verified/, tinText);
if (/AMD SEV-SNP enclave/.test(tinText)) {
  assert.match(tinText, /AMD platform fixes for known SEV-SNP attacks/, tinText);
  assert.match(tinText, /AMD-SB-3059 \(Mior/, tinText);
  assert.match(tinText, /ciphertext hiding (on|off)/, tinText);
  r.amd = (tinText.match(/AMD-SB-3059[^;\n]*/) ?? [''])[0];
}
assert.match(tinText, /(Partly verified|Verified): (AMD SEV-SNP|Intel TDX) enclave running router v/);
assert.match(tinText, /signed and logged in the public Sigstore transparency log/);
assert.match(tinText, /hybrid post-quantum/);
await p.screenshot({ path: `${out}/46-how-providers-desktop.png`, fullPage: true });
r.how = 'Tinfoil router attestation verified live in the browser';

await phone;

assert.deepEqual(errors, []);
console.log(JSON.stringify(r, null, 1));
await b.close();
