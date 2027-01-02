// E2E (demo stack started with R0_DEMO_SHIELDED=1 R0_SHIELDED_TRIAL=1), REVIEW-B, at 1280 px and 390 px:
// (1) the verification sheet keeps the rows not done together under "Not done (N)" (the "Verified: N checks passed"
//     heading and the bug sentence need a real provider: tests/browser/prod-reviewb.mjs).
// (2) Shielded: a capitalised word in mid-sentence that is no ordinary word and on no name list ("Tobenna") is hidden and marked
//     "maybe a name" in the preview; one tap leaves it in, and the provider then gets it.
// (3) the receipt sheet says where the receipt is without a tap ("Goes on Base in about ..."), from the public lists
//     only, and turns to "On Base since ..." with the transaction link while it is open.
// Usage: node tests/browser/reviewb.mjs <appUrl> <outDir>; WebKit iPhone: R0_BROWSER=webkit R0_DEVICE=iphone.
import { chromium, browserName } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { everyCheck } from './_acct.mjs';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-reviewb';
const engine = browserName + (process.env.R0_DEVICE === 'iphone' ? '-iphone' : '');
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const leafOf = (rh) => '0x' + bytesToHex(keccak_256(keccak_256(hexToBytes(rh.slice(2)))));
const b = await chromium.launch();
const errors = [];
const sizes = process.env.R0_DEVICE === 'iphone' ? [[0, 0, true]] : [[1280, 860, false], [390, 844, true]];

for (const [w, h, touch] of sizes) {
  const tag = w ? `${w}` : engine;
  const ctx = await b.newContext({ ...(w ? { viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch } : {}), extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on('pageerror', (e) => errors.push(String(e)));
  // the public batch lists: as the gateway gives them, or with the receipt's leaf in a batch once `landed` is set
  let landed, asked = [];
  await p.route('**/receipts/batches**', async (r) => {
    asked.push(r.request().url());
    const res = await r.fetch(); const j = await res.json();
    if (landed && j.chainId === 8453) j.batches = [...j.batches, { leaves: [landed], tx: '0x' + '0d'.repeat(32), block: 76160333, batch: 161, at: 1798422450 }];
    await r.fulfill({ response: res, json: j, headers: { ...res.headers(), etag: '' } });
  });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });

  // (1) the rows not done stand together
  await p.locator('.badge').first().click(); await everyCheck(p); // APP-look: the rows are on See how > Every check, one by one
  const vs = p.locator('.ck-every').last();
  await vs.locator('.not-done-title').waitFor();
  const nd = await vs.locator('.not-done-title').innerText();
  const n = Number(/Not done \((\d+)\)/.exec(nd)?.[1]);
  assert.equal(await vs.locator('ul.not-done > li').count(), n, nd);
  assert.equal(await vs.locator('ul.checks.plain:not(.not-done) > li.skip').count(), 0, 'a row not done outside the group');
  await auditOrThrow(p, `not done ${tag}`);
  await vs.locator('.not-done-title').scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/reviewb-notdone-${tag}.png`, caret: 'initial' });
  await p.keyboard.press('Escape');

  // (3) receipt sheet: an ordinary demo answer first
  await p.locator('textarea').fill('Hello from the REVIEW-B test');
  await p.locator('.send').click();
  // APP-look: the answer's Receipt button; the receipt is a sheet, or a column beside the chat on a wide screen
  await p.locator('.answer-row .receipt-act').filter({ hasText: 'Receipt' }).first().waitFor({ timeout: 40000 });
  asked = [];
  await p.locator('.answer-row .receipt-act').filter({ hasText: 'Receipt' }).first().click();
  const rs = p.locator('[role=dialog][aria-label="Answer receipt"], aside.receipt-col[aria-label="Answer receipt"]');
  // APP-look: the list line, the receipt hash and Check on Base stand under the receipt's Details
  if ((await rs.locator('.rcpt-more').getAttribute('aria-expanded')) !== 'true') await rs.locator('.rcpt-more').click();
  const line = rs.locator('.list-state');
  await line.filter({ hasText: /^Goes on Base in about (a minute|\d+ min)/ }).waitFor();
  assert.ok(asked.some((u) => /chain=8453/.test(u)) && asked.some((u) => /chain=84532/.test(u)), `lists asked: ${asked.join(' ')}`);
  for (const u of asked) assert.doesNotMatch(u, /0x[0-9a-f]{64}/i, 'a list request named a hash');
  await line.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/reviewb-receipt-waiting-${tag}.png`, caret: 'initial' });
  const rh = (await rs.locator('dt', { hasText: 'Receipt hash' }).locator('xpath=following-sibling::dd[1]').innerText()).trim();
  landed = leafOf(rh);
  await line.filter({ hasText: /^On Base since 28 Dec 2026, 01:47 UTC/ }).waitFor({ timeout: 25000 }); // looked at again every 10 s
  assert.equal(await line.getByRole('link', { name: 'Transaction on Basescan' }).getAttribute('href'), `https://basescan.org/tx/0x${'0d'.repeat(32)}`);
  await p.screenshot({ path: `${out}/reviewb-receipt-onbase-${tag}.png`, caret: 'initial' });
  await auditOrThrow(p, `receipt ${tag}`);
  landed = undefined;
  await p.keyboard.press('Escape');

  // (2) Shielded: "maybe a name"
  await p.locator('.model-btn').click();
  await p.getByRole('tab', { name: 'Shielded' }).click(); // APP-look: the list has a Verified and a Shielded half
  const row = p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' });
  await row.waitFor();
  await row.click();
  await p.locator('.bigline.k-shield, .miniline.k-shield').first().waitFor(); // APP-look: the line says Shielded (was the badge)
  await p.locator('textarea').fill('Sarah owes her supplier Tobenna money for the cement. Draft a polite reminder.');
  await p.locator('.send').click();
  const pv = p.locator('#shield-preview');
  await pv.waitFor();
  const maybe = pv.getByRole('button', { name: /^maybe a name "Tobenna" is hidden as \[PERSON_\d\]\. Leave it in$/ });
  await maybe.waitFor();
  assert.match(await maybe.innerText(), /\[PERSON_\d\]\s*maybe a name/);
  const t0 = await pv.locator('.sh-text').innerText();
  assert.ok(!/\bTobenna\b(?! maybe)/.test(t0.replace(/maybe a name/g, '')), `preview: ${t0}`);
  await maybe.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/reviewb-maybe-${tag}.png`, caret: 'initial' });
  await auditOrThrow(p, `maybe ${tag}`);
  await maybe.click();
  await pv.getByRole('button', { name: /^maybe a name "Tobenna" will be shown\. Hide it$/ }).waitFor();
  assert.match(await pv.locator('.sh-text').innerText(), /supplier Tobenna money/);
  await p.screenshot({ path: `${out}/reviewb-maybe-left-in-${tag}.png`, caret: 'initial' });
  await ctx.close();
}
await b.close();
assert.deepEqual(errors, []);
console.log(`reviewb: pass (${engine})`);
