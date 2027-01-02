// NIGHT-1: a new user's first five minutes on a phone (390 px): open, intro, set up, first answer, open the checks,
// open the receipt, check it on the proof site. Counts the taps and fails on the two faults found on 2026-12-25:
// "Show checks" opened below the fold (the tap looked like nothing happened), and checking a receipt on the proof site
// took download + open site + pick a file (now one link holding the shareable receipt after the #).
// Chromium uses a virtual passkey (the recommended choice); WebKit has none, so it takes "Start without a lock".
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
  // Intro: Next, Next, Start.
  for (const name of ['Next', 'Next', 'Start']) { const btn = p.getByRole('button', { name, exact: true }); await btn.waitFor({ timeout: 60000 }); await tap(btn, name); }
  await flat('setup');
  await tap(p.getByRole('button', { name: passkey ? /Use a passkey/ : /Start without a lock/ }), 'lock');
  const box = p.locator('textarea').first();
  await box.waitFor({ timeout: 60000 }); await flat('empty chat');
  // NIGHT-1i: 'balance 0' wrapped with the 0 alone on the next line at phone widths; each phrase now stays on one line.
  // APP-look: the empty chat no longer repeats model, price and balance; the balance is at the foot of the menu
  // ("20 credits") and the price in the model list. The same sweep runs on the balance where it now stands.
  await p.getByRole('button', { name: 'Menu', exact: true }).click();
  const bal = p.locator('.acct-credits'); await bal.waitFor();
  const lineCheck = () => p.evaluate(() => { const el = document.querySelector('.acct-credits'); if (!el) return 'no balance line';
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const parts = []; let n; while ((n = w.nextNode())) for (let i = 0; i < n.length; i++) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); parts.push({ c: n.data[i], top: b.width ? Math.round(b.top) : null }); }
    const text = parts.map((x) => x.c).join(''); const bad = [];
    if (!/\d+ credits?/.test(text)) return 'no balance line';
    for (const m of text.matchAll(/(\d+ credits?( per message)?|balance \S+)/g)) { const tops = new Set(parts.slice(m.index, m.index + m[0].length).map((x) => x.top).filter((t) => t !== null)); if (tops.size > 1) bad.push(m[0]); }
    return bad.join(', '); });
  const broken = [];
  // NIGHT-1ag: widths through a constructed style sheet, not a style attribute on the app's element: r0's page watch
  // rightly reports any outside change to the page, and the notice then covered the input in every later screenshot.
  await p.evaluate(() => { window.__nuSheet = new CSSStyleSheet(); document.adoptedStyleSheets = [...document.adoptedStyleSheets, window.__nuSheet]; });
  for (let w = 60; w <= 300; w += 4) { await p.evaluate((w) => window.__nuSheet.replaceSync(`.acct-credits { max-width: ${w}px !important; min-width: 0 !important; flex: none !important }`), w); const bad = await lineCheck(); if (bad) broken.push(`${w}px: ${bad}`); }
  await p.evaluate(() => window.__nuSheet.replaceSync(''));
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.drawer.open'), null, { timeout: 5000 });
  assert.deepEqual(broken, [], 'phrase broken across lines');
  // Free credits arrive by themselves; the user types and sends.
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 120000 });
  await tap(box, 'box'); await box.fill('What is a TEE, in one sentence?');
  await tap(p.getByRole('button', { name: /^Send/ }).first(), 'send');
  // APP-look: the answer is done when its row has the Receipt
  const ans = p.locator('.msg.assistant').last();
  await ans.locator('.receipt-act').waitFor({ timeout: 60000 });
  const firstAnswerS = (Date.now() - t0) / 1000;
  assert.equal(await p.getByText(/Something outside r0 changed this page/).count(), 0, 'page watch notice in a clean first run');
  await shot('answer'); await flat('answer');
  // Show checks: the panel is in view after the tap (it opened below the fold before).
  // APP-look: More > Show checks (one tap more than the old pill)
  await tap(ans.locator('.answer-more'), 'more');
  await tap(p.getByRole('menuitem', { name: 'Show checks' }), 'show checks');
  const panel = p.locator('section.vpanel').last();
  await panel.waitFor();
  await p.waitForFunction(() => { const r = [...document.querySelectorAll('section.vpanel')].pop().getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight * 0.6; }, null, { timeout: 5000 }).catch(async () => { throw new Error('checks panel opened out of view, top ' + (await panel.boundingBox())?.y); });
  await shot('checks'); await flat('checks');
  // Receipt, then one tap to the proof site.
  await ans.locator('.receipt-act:not(.r-wait)').waitFor({ timeout: 30000 });
  await tap(ans.locator('.receipt-act'), 'receipt');
  const sheet = p.getByRole('dialog', { name: 'Answer receipt' });
  // APP-look: the receipt's first-level button "Check it yourself" opens the proof site (same link as under Details)
  const link = sheet.getByRole('link', { name: 'Check it yourself' });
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
