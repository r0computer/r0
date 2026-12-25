// NIGHT-1: a new user's first five minutes on a phone (390 px): open, intro, set up, first answer, open the checks,
// open the receipt, check it on the proof site. Counts the taps and fails on the two faults found on 2026-12-25:
// "Show checks" opened below the fold (the tap looked like nothing happened), and checking a receipt on the proof site
// took download + open site + pick a file (now one link holding the shareable receipt after the #).
// Chromium uses a virtual passkey (the recommended choice); WebKit has none, so it takes "Device key only".
// usage: node tests/browser/newuser.mjs <app url, localhost for passkeys> [out dir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://localhost:14173/', out = '/tmp/r0t-newuser'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const passkey = browserName === 'chromium';
if (passkey) {
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
}
const taps = []; const tap = async (loc, label) => { taps.push(label); await loc.tap(); };
const flat = async (step) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${step}: sideways scrolling`);
const shot = (n) => browserName === 'chromium' ? p.screenshot({ path: `${out}/newuser-${n}.png`, caret: 'initial' }) : null;
try {
  const t0 = Date.now();
  await p.goto(url);
  // Intro: Next, Next, Set up this device.
  for (const name of ['Next', 'Next', 'Set up this device']) { const btn = p.getByRole('button', { name, exact: true }); await btn.waitFor({ timeout: 60000 }); await tap(btn, name); }
  await flat('setup');
  await tap(p.getByRole('button', { name: passkey ? /Use a passkey/ : /Device key only/ }), 'lock');
  const box = p.locator('textarea').first();
  await box.waitFor({ timeout: 60000 }); await flat('empty chat');
  // Free credits arrive by themselves; the user types and sends.
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 120000 });
  await tap(box, 'box'); await box.fill('What is a TEE, in one sentence?');
  await tap(p.getByRole('button', { name: /^Send/ }).first(), 'send');
  await p.getByRole('button', { name: 'Show checks' }).last().waitFor({ timeout: 60000 });
  const firstAnswerS = (Date.now() - t0) / 1000;
  await shot('answer'); await flat('answer');
  // Show checks: the panel is in view after the tap (it opened below the fold before).
  await tap(p.getByRole('button', { name: 'Show checks' }).last(), 'show checks');
  const panel = p.locator('section.vpanel').last();
  await panel.waitFor();
  await p.waitForFunction(() => { const r = [...document.querySelectorAll('section.vpanel')].pop().getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight * 0.6; }, null, { timeout: 5000 }).catch(async () => { throw new Error('checks panel opened out of view, top ' + (await panel.boundingBox())?.y); });
  await shot('checks'); await flat('checks');
  // Receipt, then one tap to the proof site.
  await tap(p.locator('.meta button.link', { hasText: 'Receipt' }).last(), 'receipt');
  const sheet = p.getByRole('dialog', { name: 'Answer receipt' });
  const link = sheet.getByRole('link', { name: 'Check on proof.r0.computer' });
  await link.waitFor(); await link.scrollIntoViewIfNeeded(); await shot('receipt');
  const href = await link.getAttribute('href');
  assert.match(href, /^https:\/\/proof\.r0\.computer\/check\/#r=[A-Za-z0-9_-]+$/);
  const inLink = JSON.parse(Buffer.from(href.split('#r=')[1], 'base64url').toString());
  assert.equal(inLink.core.kind, 'r0-answer-receipt'); assert.ok(!inLink.salt && !inLink.content, 'link holds the conversation');
  assert.ok(!href.includes(Buffer.from('TEE').toString('base64url')), 'question text in the link');
  taps.push('check on proof'); // opens a new tab on the public site; the checker side is tests/browser/proofcheck.mjs
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, browser: browserName, taps: taps.length, firstAnswerS, steps: taps }));
  assert.ok(taps.length <= 10, 'more taps than before: ' + taps.join(', '));
} finally { await b.close(); }
