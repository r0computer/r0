// NIGHT-49a: a new user on a phone with a screen reader (390 px). Fails on the three faults found on 2026-12-29:
// (1) the closed side menu was only moved off screen, so it stayed in the accessibility tree (every chat title) and in
// the Tab order; (2) after set-up the focus was on nothing; (3) when the answer ended, the Stop button that had the
// focus went away and the focus fell to the page, so a screen reader started again from the top.
// usage: node tests/browser/srfocus.mjs <app url, localhost for passkeys>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const [url = 'http://localhost:14173/'] = process.argv.slice(2);
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const passkey = browserName === 'chromium';
if (passkey) { const cdp = await ctx.newCDPSession(p); await cdp.send('WebAuthn.enable'); await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } }); }
const focused = () => p.evaluate(() => { const e = document.activeElement; return !e || e === document.body ? 'page' : `${e.tagName.toLowerCase()} ${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 60)}`; });
try {
  await p.goto(url);
  for (const name of ['Next', 'Next', 'Start']) { const btn = p.getByRole('button', { name, exact: true }); await btn.waitFor({ timeout: 60000 }); await btn.tap(); }
  await p.getByRole('button', { name: passkey ? /Use a passkey/ : /Start without a lock/ }).tap();
  const box = p.locator('textarea').first(); await box.waitFor({ timeout: 60000 });
  await p.waitForTimeout(500);
  assert.equal(await focused(), 'h1 r0 chat', 'focus after set-up');
  const menu = p.getByRole('complementary', { name: 'Chats and settings' });
  assert.equal(await menu.count(), 0, 'closed menu is in the accessibility tree');
  // Open the menu: it is there and readable; close it: gone again once it has slid out.
  await p.getByRole('button', { name: 'Menu', exact: true }).tap();
  await menu.waitFor();
  assert.ok(await menu.getByRole('button', { name: 'New chat' }).isVisible(), 'open menu readable');
  await p.getByRole('button', { name: 'Close menu' }).tap();
  await menu.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
  await p.waitForTimeout(600);
  assert.equal(await menu.count(), 0, 'menu still in the accessibility tree after closing');
  // Tab from the top of the page never reaches the closed menu's buttons.
  await p.evaluate(() => { document.activeElement?.blur(); });
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Tab'); assert.equal(await p.evaluate(() => !!document.activeElement?.closest('.drawer')), false, `Tab ${i + 1} reached the closed menu`); }
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 120000 });
  await box.tap(); await box.fill('What is a TEE, in one sentence?');
  await p.getByRole('button', { name: /^Send/ }).first().tap();
  const stop = p.getByRole('button', { name: 'Stop', exact: true });
  await stop.waitFor({ timeout: 30000 });
  await stop.focus();
  await p.locator('.msg.assistant .receipt-act').last().waitFor({ timeout: 60000 }); // APP-look: the answer's row (was the Show checks pill)
  await p.waitForTimeout(500);
  assert.match(await focused(), /^h2 Answer from /, 'focus after the answer ended');
  // The box keeps the focus when it had it.
  await box.tap(); await box.fill('And in two?');
  await p.getByRole('button', { name: /^Send/ }).first().tap();
  await box.focus();
  await p.locator('.msg.assistant .receipt-act').nth(1).waitFor({ timeout: 60000 });
  await p.waitForTimeout(500);
  assert.equal(await p.evaluate(() => document.activeElement?.tagName), 'TEXTAREA', 'focus taken from the message box');
  assert.deepEqual(errors, []);
  console.log(`srfocus (${browserName}) ok`);
} finally { await b.close(); }
