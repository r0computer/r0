// E2E (demo stack started with R0_DEMO_SHIELDED=1 R0_SHIELDED_TRIAL=1), REVIEW-E, the outside reviewer's sentences at
// 390 px (phone) and 1280 px: each name is hidden in the preview (written in capitals, in small letters, names that are
// also words or days, Pidgin), no ordinary word is, every word can be tapped in a message written in capitals, and no
// hidden name reaches the network in the clear.
// Usage: node tests/browser/reviewe.mjs <appUrl> <outDir>; WebKit iPhone: R0_BROWSER=webkit R0_DEVICE=iphone.
import { chromium, browserName } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-reviewe';
const engine = browserName + (process.env.R0_DEVICE === 'iphone' ? '-iphone' : '');
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
// The reviewer's five sentences (review-e/README.md), then the capitals and small-letters forms of the first.
const CASES = [
  ['Blessing and Precious said Sunday will pay Friday.', ['Blessing', 'Precious', 'Sunday']],
  ['abeg tell chinedu say emeka don pay', ['chinedu', 'emeka']],
  ['TUNDE OWES ME MONEY', ['TUNDE']],
  ['Can you remind Oluwaseun Adeyemi-Cole about his rent?', ['Oluwaseun Adeyemi-Cole']],
  ['i will mark the date in may and hope the grace period is long', []],
  ['BLESSING AND PRECIOUS SAID SUNDAY WILL PAY FRIDAY', ['BLESSING', 'PRECIOUS', 'SUNDAY']],
];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const b = await chromium.launch();
const errors = [];
const sizes = process.env.R0_DEVICE === 'iphone' ? [[0, 0, true]] : [[390, 844, true], [1280, 860, false]];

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
  await p.locator('.bigline.k-shield, .miniline.k-shield').first().waitFor();
  const send = async (text) => { await p.locator('textarea').fill(text); if (touch) await p.locator('.send').click(); else await p.locator('textarea').press('Enter'); };
  const pv = p.locator('#shield-preview');
  let i = 0;
  for (const [text, names] of CASES) {
    i++;
    await send(text);
    if (!names.length) {
      // nothing personal: no preview with a hidden word (the message goes, or the preview shows only tappable words)
      await p.waitForTimeout(1500);
      if (await pv.count()) { assert.equal(await pv.getByRole('button', { name: /is hidden as/ }).count(), 0, `a word hidden in "${text}"`); await pv.getByRole('button', { name: 'Edit' }).click(); }
      await p.locator('textarea').fill('');
      continue;
    }
    await pv.waitFor().catch(async (e) => { console.log(`case ${i} at ${tag}: no preview`, (await p.locator('body').innerText()).slice(-600)); throw e; });
    for (const n of names) await pv.getByRole('button', { name: new RegExp(`"${esc(n)}" is hidden as \\[PERSON_\\d+\\]`) }).waitFor();
    const shown = await pv.getByRole('button', { name: /is hidden as/ }).allInnerTexts();
    assert.equal(shown.length, names.length, `${text}: hidden ${JSON.stringify(shown)}`);
    if (text === text.toUpperCase()) await pv.getByRole('button', { name: /^Hide "(OWES|PAY)"$/ }).waitFor(); // capitals: every word can be tapped
    await p.screenshot({ path: `${out}/reviewe-${i}-${tag}.png`, caret: 'initial' });
    await auditOrThrow(p, `reviewe ${i} ${tag}`);
    // Sent only at the end: a name hidden once in a chat is hidden again without a preview, so each sentence before
    // it is looked at and taken back (Edit).
    if (i === CASES.length) {
      sent.length = 0;
      await pv.getByRole('button', { name: /^(Send as shown|Accept and send)$/ }).click();
      await p.locator('.msg.assistant').last().waitFor({ timeout: 40000 });
      await p.waitForTimeout(500);
      assert.ok(!/Blessing|Precious|Sunday/i.test(sent.join('\n')), 'a hidden name reached the network in the clear');
    } else await pv.getByRole('button', { name: 'Edit' }).click();
  }
  await ctx.close();
}
await b.close();
assert.deepEqual(errors, []);
console.log(`reviewe: pass (${engine})`);
