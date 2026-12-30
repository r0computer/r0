// LIVE (S1-open): the free Shielded trial on app.r0.computer, as a new visitor. The owner's sample text goes through the
// preview with no name, email or phone in the clear; the answer comes back with the values restored on the device; 5
// trial messages are answered and the sixth is refused with the plain message, without spending Verified credits.
// Spends 5 short Shielded messages (trial models only, answers capped by the gateway). Run once per UTC day per address.
// Usage: node tests/browser/prod-shieldtrial.mjs [appUrl] [outDir]
// The device claims the address's 5 messages at start-up, so a second run from the same address on the same UTC day
// gets none (by design): run it first thing after 00:00 UTC, before any deploy (its tracking check opens the app).
// Screenshots keep the caret: Playwright's default hides it by writing a style attribute on the focused field, which
// r0's page watch rightly reports as a change made outside r0.
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctCredits } from './_acct.mjs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const out = process.argv[3] ?? '/tmp/r0-prod-shieldtrial';
fs.mkdirSync(out, { recursive: true });
const cfg = await (await fetch(new URL('api/config', url))).json();
assert.ok(cfg.shielded?.trial, 'the trial is not open in /api/config');
const pick = cfg.shielded.models.filter((m) => cfg.shielded.trial.models.includes(m.id)).sort((a, b) => a.credits - b.credits)[0];
const SAMPLE = 'My name is Mehmet Y\u0131lmaz, my email is mehmet@example.com and my phone is 0532 000 00 00. Write a short message to my landlord Ay\u015fe Demir about a broken heater.';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
const p = await ctx.newPage(); p.setDefaultTimeout(30000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
process.on('uncaughtException', async (e) => { await p.screenshot({ path: `${out}/fail.png`, caret: 'initial' }).catch(() => {}); console.error(e); process.exit(1); });
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge').filter({ hasText: /Verified|Partly/ }).waitFor({ timeout: 60000 });
await p.waitForTimeout(3000); // the start-up claims (free credits, trial messages)
const before = await acctCredits(p);
await p.locator('.model-btn').click();
await p.getByRole('searchbox', { name: 'Find a model' }).fill(pick.name).catch(() => {});
const row = p.locator('.sh-opt').filter({ hasText: pick.name }).first();
await row.locator('.sh-trial', { hasText: 'Free trial' }).waitFor();
await row.click();
await p.locator('.sh-badge').first().waitFor();
const pv = p.locator('#shield-preview');
const texts = [SAMPLE, 'Shorter, please.', 'Now one sentence.', 'Thanks. Say goodbye.', 'One word only.'];
for (let i = 0; i < 6; i++) {
  await p.locator('textarea').fill(texts[i] ?? 'And one more.');
  await p.locator('.send').click();
  if (i === 0) {
    await pv.waitFor();
    const t = await pv.locator('.sh-text').innerText();
    for (const v of ['Mehmet', 'Y\u0131lmaz', 'Ay\u015fe', 'Demir', 'mehmet@example.com', '0532']) assert.ok(!t.includes(v), `preview shows ${v}: ${t}`);
    console.log('preview: ' + t);
    await p.screenshot({ path: `${out}/preview.png`, caret: 'initial' });
    await pv.getByRole('button', { name: /^(Accept and send|Send as shown)$/ }).click();
  } else {
    // S1-ux: a follow-up with nothing new goes at once; the preview opens only when something new is found
    await Promise.race([pv.waitFor(), p.locator('.msg.user').nth(i).waitFor()]);
    if (await pv.isVisible()) await pv.getByRole('button', { name: /^(Accept and send|Send as shown)$/ }).click();
  }
  if (i < 5) {
    const ans = p.locator('.msg.assistant').nth(i);
    await ans.locator('.sh-note, .error').first().waitFor({ timeout: 90000 }).catch(async (e) => { await p.screenshot({ path: `${out}/fail-${i}.png`, caret: 'initial' }); throw e; });
    const a = await ans.innerText();
    assert.ok(!/free Shielded messages are used up/.test(a), `message ${i + 1} was refused, not answered (this address claimed today's trial already?)`);
    if (i === 0) { console.log('answer 1: ' + a.slice(0, 300).replace(/\n/g, ' ')); assert.ok(!/\[PERSON_\d\]/.test(a), 'a placeholder was left in the answer'); }
    console.log(`message ${i + 1}: answered`);
  } else {
    await p.getByText(/Today's free Shielded messages are used up/).first().waitFor();
    console.log('message 6: refused, "Today\'s free Shielded messages are used up"');
  }
}
await p.screenshot({ path: `${out}/after.png`, caret: 'initial' });
assert.equal(await p.getByText('Something outside r0 changed').count(), 0, 'page watch warning');
assert.equal(await acctCredits(p), before, 'trial messages spent Verified credits');
assert.deepEqual(errors, []);
console.log(`prod-shieldtrial: ok (${pick.name})`);
await b.close();
