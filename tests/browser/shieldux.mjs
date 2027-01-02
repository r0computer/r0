// E2E (demo stack with R0_DEMO_SHIELDED=1 R0_SHIELDED_TRIAL=1 R0_DEMO_MANY=1): S1-ux, Shielded without an invite.
// The picker lists free-trial models first and marks the other one "Invite only"; tapping it explains and picks
// nothing. A chat already on that model shows a one-tap switch to the closest trial model, and the text stays. The
// full preview opens for the first message and for something new; a repeat goes at once with one line and a View.
// Usage: node tests/browser/shieldux.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { pickerHalf } from './_look.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { acctItem, settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-shieldux';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage(); p.setDefaultTimeout(20000);
p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 });

// 1. picker: trial first, the expensive one is invite only and cannot be picked
await p.locator('.model-btn').click(); await pickerHalf(p, 'Shielded'); // APP-look: the list's Shielded half
await p.getByRole('button', { name: /Show all \d+ Shielded models/ }).click();
const rows = p.locator('.sh-opt');
const names = await rows.evaluateAll((ls) => ls.map((l) => ({ n: (l.querySelector('.opt-name b') ?? l.querySelector('.opt-name')).textContent /* APP-look: the name is the row's <b>, tags follow */, inv: !!l.querySelector('.sh-invonly'), trial: !!l.querySelector('.sh-trial') })));
const firstInv = names.findIndex((x) => x.inv);
assert.ok(firstInv > 0 && names.slice(0, firstInv).every((x) => x.trial) && names.slice(firstInv).every((x) => x.inv), JSON.stringify(names));
await p.locator('.sh-inv', { hasText: 'Invite only' }).waitFor();
const inv = rows.nth(firstInv), invName = names[firstInv].n;
await inv.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/picker-invite-only.png`, caret: 'initial' });
await inv.click();
await p.getByText(`${invName} is invite only.`).first().waitFor();
assert.notEqual(await p.locator('.model-btn .model-name, .model-btn').first().innerText().then((t) => t.includes(invName)), true, 'an invite-only model was picked');

// 2. a chat already on that model (as after an invite was removed): one tap to the closest trial model, text stays
await p.keyboard.press('Escape');
await p.locator('.picker-pop').waitFor({ state: 'detached' });
await settingsPage(p, 'Invite code'); // APP-look: Settings > Shielded > Invite code
const sinv = p.locator('.sh-invite');
await sinv.locator('#sh-inv-code').fill('r0i-demo-demo-demo-demo-demo-demo-de');
await sinv.getByRole('button', { name: 'Save' }).click();
await sinv.locator('.sh-inv-n').waitFor({ timeout: 20000 });
await p.keyboard.press('Escape');
await p.locator('.model-btn').click(); await pickerHalf(p, 'Shielded'); // APP-look: the list's Shielded half
await p.getByRole('button', { name: /Show all \d+ Shielded models/ }).click();
await rows.filter({ hasText: invName }).click();
await p.locator('.bigline.k-shield, .miniline.k-shield').first().waitFor(); // APP-look: the line says Shielded (was the badge)
await settingsPage(p, 'Invite code');
await sinv.getByRole('button', { name: 'Remove invite code' }).click();
await sinv.getByText('Invite code removed from this device.').waitFor();
await p.keyboard.press('Escape');
const lockedBox = p.locator('.composer textarea');
await lockedBox.fill('keep this draft');
const locked = p.locator('.sh-locked');
await locked.getByText(`${invName} is invite only.`).waitFor();
await p.screenshot({ path: `${out}/locked-switch.png`, caret: 'initial' });
await locked.getByRole('button', { name: /Switch to .* \(free trial\)/ }).click();
await locked.waitFor({ state: 'detached' });
assert.equal(await lockedBox.inputValue(), 'keep this draft', 'the draft was lost');
await lockedBox.fill('');

// pick a trial model by the picker instead and check the preview rules
await p.locator('.model-btn').click();
await rows.filter({ hasText: 'Shielded demo (simulated)' }).click();
await p.locator('.bigline.k-shield, .miniline.k-shield').first().waitFor(); // APP-look: the line says Shielded (was the badge)
const box = p.locator('.composer textarea');
await box.fill('My name is Maria Lopez. Write me a haiku.');
await p.locator('.send').click();
const pv = p.locator('#shield-preview');
await pv.waitFor(); // first Shielded message of the chat
await pv.getByRole('button', { name: /^(Accept and send|Send as shown)$/ }).click();
await p.locator('.msg.assistant').first().getByText(/Reply to/).waitFor({ timeout: 30000 });
await box.fill('Thanks Maria Lopez, make it shorter.');
await p.locator('.send').click();
const line = p.locator('.sh-sent');
await line.getByText('A name hidden').waitFor(); // nothing new: sent at once, one line
assert.equal(await pv.count(), 0, 'the preview opened for a repeat');
await line.getByRole('button', { name: 'View' }).click();
await line.getByText(/As sent: .*\[PERSON_1\]/).waitFor();
await p.screenshot({ path: `${out}/sent-line.png`, caret: 'initial' });
await p.locator('.msg.assistant').nth(1).getByText(/Reply to/).waitFor({ timeout: 30000 });
await box.fill('Also mail maria@example.com');
await p.locator('.send').click();
await pv.waitFor(); // a new kind of detail
await pv.getByRole('button', { name: 'Edit' }).click();
assert.deepEqual(errors, []);
console.log('shieldux: ok');
await b.close();
