// E2E (demo stack started with R0_DEMO_SHIELDED=1 R0_SHIELDED_TRIAL=1): S1-trial. Without an invite, the Shielded demo
// model carries a "Free trial" tag; a message goes through the preview and is paid with one free trial token (asked
// for at start, directly); the simulated provider sees only placeholders; the device restores the values; Settings
// shows how many free messages are left. No credits are bought or spent.
// Usage: node tests/browser/shieldtrial.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { pickerHalf } from './_look.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem, acctCredits, settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-shieldtrial';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [];
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.png`, caret: 'initial' });

for (const [w, h, touch] of [[1280, 860, false], [390, 844, true]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 }); // the start-up claims are done
  const verifiedBefore = await acctCredits(p);

  // picker: the trial tag on the Shielded model
  await p.locator('.model-btn').click();
  await pickerHalf(p, 'Shielded'); // APP-look: the list's Shielded half
  const row = p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' });
  await row.waitFor();
  await row.locator('.sh-trial', { hasText: 'Free trial' }).waitFor();
  await shot(p, `trial-picker-${w}`);
  await auditOrThrow(p, `trial picker ${w}`);
  await row.click();
  await p.locator('.bigline.k-shield, .miniline.k-shield').first().waitFor(); // APP-look: the line says Shielded (was the badge)

  // a message without an invite: paid with a trial token
  await p.locator('textarea').fill('My colleague Anna Keller asked for a note. Her email is anna@example.org.');
  await p.locator('.send').click();
  const pv = p.locator('#shield-preview');
  await pv.waitFor();
  const t = await pv.locator('.sh-text').innerText();
  assert.ok(t.includes('[PERSON_1]') && t.includes('[EMAIL_1]') && !t.includes('Anna Keller'), `preview: ${t}`);
  await auditOrThrow(p, `trial preview ${w}`);
  await pv.getByRole('button', { name: /^(Accept and send|Send as shown)$/ }).click();
  const ans = p.locator('.msg.assistant').last();
  await ans.getByText(/I see no e-mail address/).waitFor({ timeout: 30000 });
  assert.match(await ans.innerText(), /Reply to Anna Keller/);
  assert.equal(await acctCredits(p), verifiedBefore, 'a trial message spent Verified credits');
  await shot(p, `trial-answer-${w}`);
  await auditOrThrow(p, `trial answer ${w}`);

  // U-shieldthink: a thinking model shows its reasoning (values restored on the device) before the answer
  await p.locator('textarea').fill('#reasoning please greet my colleague Anna Keller');
  await p.locator('.send').click();
  await p.locator('.sh-sent').getByText('A name hidden').waitFor(); // S1-ux: nothing new, so no full preview
  assert.equal(await pv.count(), 0, 'the preview opened for a repeat');
  const ans2 = p.locator('.msg.assistant').nth(1);
  await ans2.getByText(/I see no e-mail address/).waitFor({ timeout: 30000 });
  const rs = ans2.locator('details.reasoning');
  await rs.locator('summary', { hasText: /^Reasoning \(\d+ words\)$/ }).waitFor();
  await rs.locator('summary').click();
  assert.match(await rs.locator('.reasoning-text').innerText(), /I am thinking about Anna Keller for a moment\./);

  // Settings: how many are left
  await settingsPage(p, 'Invite code'); // APP-look: Settings > Shielded > Invite code
  const inv = p.locator('.sh-invite');
  await inv.waitFor();
  await inv.locator('.sh-trial-n', { hasText: /Free trial: 3 free Shielded messages left on this device today/ }).waitFor();
  // U-tz: the UTC reset is also given in the device's own clock (the browser runs on UTC here, so only the wait shows)
  assert.match(await inv.locator('.sh-trial-n').innerText(), /from 00:00 UTC \((?:\d\d:\d\d your time, )?in \d+ (?:hour|minute)s?(?: \d+ minutes?)?\)\./);
  await inv.scrollIntoViewIfNeeded();
  await shot(p, `trial-settings-${w}`);
  await auditOrThrow(p, `trial settings ${w}`, { dialog: '[role=dialog]' });
  const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(over <= 0, `page wider than the screen by ${over}px`);
  await ctx.close();
}
await b.close();
assert.deepEqual(errors.filter((e) => !/favicon|net::ERR/.test(e)), [], 'page errors');
console.log('shieldtrial: ok');
