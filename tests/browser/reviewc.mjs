// E2E (demo stack started with R0_DEMO_SHIELDED=1 R0_SHIELDED_TRIAL=1), REVIEW-C, at 1280 px and 390 px:
// (1) a message in small letters: "my sister amaka owes tunde money" hides two names and keeps "owes" and "money";
//     the preview says once "You write in small letters, so a name is easier to miss. Tap any word to hide it.",
//     and any word can be tapped to hide it (here "cement"). The provider gets the placeholders.
// (2) the line is said once on this device: the next message in small letters with a new name has no line.
// (3) a name at the start of a sentence before a comma ("Tobenna, can you send it?") is hidden.
// Usage: node tests/browser/reviewc.mjs <appUrl> <outDir>; WebKit iPhone: R0_BROWSER=webkit R0_DEVICE=iphone.
import { chromium, browserName } from './_browser.mjs';
import { pickerHalf } from './_look.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-reviewc';
const engine = browserName + (process.env.R0_DEVICE === 'iphone' ? '-iphone' : '');
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const LINE = 'You write in small letters, so a name is easier to miss. Tap any word to hide it.';
const b = await chromium.launch();
const errors = [];
const sizes = process.env.R0_DEVICE === 'iphone' ? [[0, 0, true]] : [[1280, 860, false], [390, 844, true]];

for (const [w, h, touch] of sizes) {
  const tag = w ? `${w}` : engine;
  const ctx = await b.newContext({ ...(w ? { viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch } : {}), extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on('pageerror', (e) => errors.push(String(e)));
  const sent = [];
  p.on('request', (r) => { if (r.method() === 'POST' && /\/api\//.test(r.url())) sent.push(r.postData() ?? ''); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.locator('.model-btn').click();
  await p.getByRole('tab', { name: 'Shielded' }).click(); // APP-look: the list has a Verified and a Shielded half
  const row = p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' });
  await row.waitFor();
  await row.click();
  await p.locator('.bigline.k-shield, .miniline.k-shield').first().waitFor(); // APP-look: the line says Shielded (was the badge)
  const send = async (text) => { await p.locator('textarea').fill(text); if (touch) await p.locator('.send').click(); else await p.locator('textarea').press('Enter'); };

  // (1) small letters
  await send('my sister amaka owes tunde money for the cement, can u write a reminder');
  const pv = p.locator('#shield-preview');
  await pv.waitFor();
  await pv.getByRole('note').filter({ hasText: LINE }).waitFor();
  await pv.getByRole('button', { name: /^name "amaka" is hidden as \[PERSON_1\]/ }).waitFor();
  await pv.getByRole('button', { name: /^maybe a name "tunde" is hidden as \[PERSON_2\]/ }).waitFor();
  const t0 = await pv.locator('.sh-text').innerText();
  assert.match(t0, /\[PERSON_1\] owes \[PERSON_2\]/, t0);
  assert.match(t0, /money for the cement/, t0);
  await p.screenshot({ path: `${out}/reviewc-small-${tag}.png`, caret: 'initial' });
  await auditOrThrow(p, `small ${tag}`);
  // any word can be tapped (also by keyboard)
  const cement = pv.getByRole('button', { name: 'Hide "cement"' });
  if (touch) await cement.tap(); else { await cement.focus(); await p.keyboard.press('Enter'); }
  await pv.locator('.sh-text').filter({ hasText: /for the \[HIDDEN_1\]/ }).waitFor();
  await pv.getByRole('note').filter({ hasText: LINE }).waitFor(); // stays while the preview is open
  await p.screenshot({ path: `${out}/reviewc-tapped-${tag}.png`, caret: 'initial' });
  sent.length = 0;
  await pv.getByRole('button', { name: /^(Send as shown|Accept and send)$/ }).click();
  await p.locator('.msg.assistant').last().waitFor({ timeout: 40000 });
  await p.waitForTimeout(500);
  const body = sent.join('\n');
  assert.ok(!/amaka|tunde|cement/i.test(body), 'a hidden word reached the network in the clear');

  // (2) said once: a new name in small letters opens the preview again, without the line
  await send('my boss kipchoge fired me today and i dont know what to do');
  await pv.waitFor();
  await pv.getByRole('button', { name: /"kipchoge" is hidden as \[PERSON_\d\]/ }).waitFor();
  assert.equal(await pv.getByRole('note').filter({ hasText: LINE }).count(), 0, 'the small-letters line came twice');
  await pv.getByRole('button', { name: 'Hide "today"' }).waitFor(); // words can still be tapped
  await pv.getByRole('button', { name: 'Edit' }).click();

  // (3) a name at the start of a sentence, before a comma
  await send('Tobenna, can you send it before Friday?');
  await pv.waitFor();
  await pv.getByRole('button', { name: /"Tobenna" is hidden as \[PERSON_\d\]/ }).waitFor();
  // REVIEW-E: every word can be tapped in every message now, also in one written with capitals (was: none there)
  await pv.getByRole('button', { name: 'Hide "send"' }).waitFor();
  await p.screenshot({ path: `${out}/reviewc-start-${tag}.png`, caret: 'initial' });
  await ctx.close();
}
await b.close();
assert.deepEqual(errors, []);
console.log(`reviewc: pass (${engine})`);
