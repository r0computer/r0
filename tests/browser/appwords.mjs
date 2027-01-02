// APP-words (owner, 2026-12-26): with a Shielded model picked, the new-chat screen said the model runs inside a verified
// hardware enclave and that r0 can't read the messages. Each mode now has its own true text on every screen a user of
// that mode sees: the new-chat screen, the "how do I know which model answered" card, the document and image chips
// and the prompt guard. The demo stack's configuration is switched to live mode (as in pqdown.mjs) so the texts of real
// use show instead of the demo notice. Nothing is sent to a model.
// Stack: R0_DEMO_SHIELDED=1 R0_SHIELDED_TRIAL=1 (the trial tag lets the Shielded demo model be picked without an invite).
// Usage: node tests/browser/appwords.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { everyCheck } from './_acct.mjs';
import { pickerHalf } from './_look.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-appwords';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [];
// APP-look: the empty chat is the big line now: a headline, one line below it, "See how" (the how-do-I-know card) and
// the examples. It follows the device's check, so on a demo stack the Verified model shows the demo words; what stays
// provable here is that a non-Shielded model never names a reader and that the Shielded words are its own.
const VERIFIED_NOT = /can read it|passes it on|swapped/;

for (const [w, h, touch] of [[1280, 860, false], [390, 844, true]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.route(/\/api\/config(\?|$)/, async (r) => {
    const res = await r.fetch(); const c = await res.json();
    if (/127\.0\.0\.1|localhost/.test(url)) c.mode = 'live';
    await r.fulfill({ response: res, json: c });
  });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  const empty = p.locator('.empty .bigline');
  await empty.waitFor();

  // Verified (the default model): no reader named, the line is not the Shielded one
  await p.locator('.bigline:not(.k-check)').waitFor({ timeout: 30000 });
  assert.equal(await p.locator('.bigline.k-shield').count(), 0, `${w}: not the Shielded line`);
  assert.doesNotMatch(await empty.innerText(), VERIFIED_NOT, `${w}: Verified text`);
  await p.locator('.bigline .see-how').click(); await everyCheck(p); // APP-look: See how > Every check, one by one holds this card
  assert.match(await p.locator('.howknow').innerText(), /hardware report/);
  await p.locator('.howknow .link', { hasText: 'Close' }).click(); await p.keyboard.press('Escape'); // back to See how, then closed
  await p.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Meeting notes: send the draft on Friday.') });
  assert.match(await p.locator('.doc-chip').innerText(), /encrypted message to the enclave/);
  await p.locator('.doc-chip .x').click();
  await p.screenshot({ path: `${out}/verified-${w}.png`, caret: 'initial' });

  // Shielded: its own text, and no enclave words anywhere on the new-chat screen
  await p.locator('.model-btn').click(); await pickerHalf(p, 'Shielded'); // APP-look: the list's Shielded half
  await p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' }).click();
  await p.locator('.bigline.k-shield').waitFor();
  const t = await empty.innerText();
  // APP-look words (README, Shielded row): the line says r0 "passes it on" and the model "reads it"; the headline names the
  // provider who can read it; below: details are swapped first, some can be missed
  for (const must of [/can read it\./, /Names and other details your device finds are swapped first/, /Some can be missed/, /passes it on/]) assert.match(t, must, `${w}: ${must}`);
  assert.doesNotMatch(t, /inside a verified|can.t read|cannot read|encrypted on your device/);
  // the balance on that screen is what pays for the model: today's free trial messages, not Verified credits
  await p.locator('.empty p.small', { hasText: /free trial messages left today: \d+/i }).waitFor();
  await p.locator('.bigline .see-how').click(); await everyCheck(p); // APP-look: See how > Every check, one by one holds this card
  const hk = await p.locator('.howknow').innerText();
  assert.match(hk, /is a Shielded model/); assert.match(hk, /no receipt/i);
  assert.doesNotMatch(hk, /hardware report|only that enclave can read/);
  await p.locator('.howknow .link', { hasText: 'Close' }).click(); await p.keyboard.press('Escape'); // back to See how, then closed
  await p.locator('input[type=file]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Meeting notes: send the draft on Friday.') });
  const chip = await p.locator('.doc-chip').innerText();
  assert.match(chip, /The provider reads it after the details we detect are swapped on this device/);
  assert.doesNotMatch(chip, /enclave/);
  await p.locator('.doc-chip .x').click();
  await p.screenshot({ path: `${out}/shielded-${w}.png`, caret: 'initial' });
  const all = await p.locator('main').innerText();
  assert.doesNotMatch(all, /encrypted on your device to that enclave|so r0 can't read them/, `${w}: no Verified sentence left on the Shielded screen`);
  await auditOrThrow(p, `appwords shielded ${w}`);

  // and back to a Verified model: the Verified text returns
  await p.locator('.model-btn').click();
  await p.getByRole('tab', { name: 'Verified' }).click(); // APP-look: the list opens on the half of the current model
  await p.locator('.picker-opt:not(.sh-opt)').first().click();
  await p.locator('.bigline:not(.k-shield):not(.k-check)').waitFor();
  assert.doesNotMatch(await empty.innerText(), VERIFIED_NOT);
  await ctx.close();
}
assert.deepEqual(errors, []);
console.log('appwords: ok'); await b.close();
