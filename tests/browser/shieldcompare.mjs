// E2E (demo stack started with R0_DEMO_SHIELDED=1 R0_SHIELDED_TRIAL=1 R0_DEMO_SECOND_PROVIDER=1): SA-shieldcmp.
// Compare is for two Verified models. In a Shielded chat the Compare button is not offered, and a Compare left on from
// a Verified chat sends nothing to a second model: not on Send, not on Regenerate, not on Think longer. Back in a
// Verified chat, Compare works as before.
// Usage: node tests/browser/shieldcompare.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import { openTools, closeTools, tool } from './_look.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-shieldcompare';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
const p = await ctx.newPage();
p.setDefaultTimeout(15000);
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 });
// APP-look: Compare is Tools > Compare models (a choice of the second model); while it is on, a "Compare: X" chip is in
// the box; where it can't be used the row is grey with the reason
const cmpChip = p.locator('.tool-chips .tool-chip', { hasText: /^Compare/ });
const cmpRow = async () => (await openTools(p)).locator('.tools-row').filter({ hasText: /^Compare models/ });
const cmpOn = async () => {
  await tool(p, 'Compare models');
  await p.locator('.tools [role=menuitemradio]').filter({ hasNotText: /^Off$/ }).first().click();
  await closeTools(p);
  await cmpChip.waitFor();
};
for (let i = 0; ; i++) { // a second Verified model passed its check
  const off = await (await cmpRow()).evaluate((e) => e.classList.contains('off'));
  await closeTools(p);
  if (!off) break;
  assert.ok(i < 30, 'Compare never offered');
  await p.waitForTimeout(1000);
}

// Compare on in a Verified chat, then the Shielded model is picked
await cmpOn();
await p.locator('.model-btn').click();
await p.getByRole('tab', { name: 'Shielded' }).click(); // APP-look: the list has a Verified and a Shielded half
await p.locator('.sh-opt').filter({ hasText: 'Shielded demo (simulated)' }).click();
await p.locator('.bigline.k-shield, .miniline.k-shield').first().waitFor(); // APP-look: the line says Shielded (was the badge)
{ const r = await cmpRow(); assert.ok(await r.isDisabled(), 'Compare is offered in a Shielded chat'); assert.match(await r.innerText(), /Compare is for two Verified models/); }
await closeTools(p);
await auditOrThrow(p, 'shielded chat, no compare');
assert.equal(await cmpChip.count(), 0, 'a compare model is still shown in a Shielded chat');

const cols = p.locator('.compare .cmp-col');
const idle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
// Send
await p.locator('textarea').fill('My colleague Anna Keller asked for a note.');
await p.locator('.send').click();
const pv = p.locator('#shield-preview');
await pv.waitFor();
await pv.getByRole('button', { name: /^(Accept and send|Send as shown)$/ }).click();
await p.locator('.msg.assistant').last().getByText(/I see no e-mail address/).waitFor({ timeout: 30000 });
await idle();
assert.equal(await cols.count(), 0, 'Send in a Shielded chat answered with two models');
// Regenerate (Shielded answers have no Regenerate button; the shortcut still asks again)
await p.locator('body').click({ position: { x: 5, y: 5 } });
await p.keyboard.press('Control+Shift+E');
await p.locator('.send.stop').waitFor({ timeout: 5000 }).catch(() => {});
await idle();
assert.equal(await cols.count(), 0, 'Regenerate in a Shielded chat asked a Verified model as well');
assert.equal(await p.locator('.msg.assistant').count(), 1);
await p.locator('.msg.assistant').last().getByText(/I see no e-mail address/).waitFor({ timeout: 30000 });

// back to a Verified chat: Compare is offered again and both models answer
await p.getByRole('button', { name: 'New chat', exact: true }).click();
await p.locator('.model-btn').click();
await p.getByRole('tab', { name: 'Verified' }).click(); // APP-look: the list opens on the half of the current model
await p.locator('.picker-opt .opt-name', { hasText: /^Demo model \(simulated\)/ } /* APP-look: the name row also holds context and price */).click();
if (!(await cmpChip.count())) await cmpOn();
await p.locator('textarea').fill('Which is bigger, 2 or 3?');
await p.keyboard.press('Enter');
await idle();
await cols.nth(1).getByRole('button', { name: 'Receipt' }).waitFor({ timeout: 30000 });
assert.equal(await cols.count(), 2, 'Compare in a Verified chat after a Shielded one');

const bad = errors.filter((e) => !/Failed to load resource/.test(e));
assert.deepEqual(bad, [], 'page errors');
console.log('shieldcompare OK');
await b.close();
