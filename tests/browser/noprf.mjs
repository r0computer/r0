// NIGHT-1f: a new user whose passkey app has no PRF extension (older Android password managers, some Windows and
// third-party providers). Before: the passkey was made (left unused in their list), a second fingerprint prompt
// followed, then "does not support the PRF extension. Use a wallet or device key instead." with the passkey button
// still the green choice. Now: no second prompt, a plain sentence naming the unused passkey, and the device key
// becomes the choice on the same screen; one tap finishes setup.
// usage: node tests/browser/noprf.mjs <app url on localhost> [out dir]   (Chromium only: virtual authenticator)
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://localhost:14173/', out = '/tmp/r0t-noprf'] = process.argv.slice(2);
if (browserName !== 'chromium') { console.log(JSON.stringify({ ok: true, skipped: 'needs a virtual authenticator' })); process.exit(0); }
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const cdp = await ctx.newCDPSession(p);
await cdp.send('WebAuthn.enable');
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: false, automaticPresenceSimulation: true } });
// count WebAuthn prompts the page asks for
await p.addInitScript(() => { const c = navigator.credentials; for (const f of ['create', 'get']) { const o = c[f].bind(c); c[f] = (...a) => { window.__wa = (window.__wa || 0) + 1; return o(...a); }; } });
try {
  await p.goto(url);
  for (const name of ['Next', 'Next', 'Set up this device']) { const btn = p.getByRole('button', { name, exact: true }); await btn.waitFor({ timeout: 60000 }); await btn.tap(); }
  const pk = p.getByRole('button', { name: /Use a passkey/ });
  await pk.waitFor(); await p.waitForFunction(() => { const b = [...document.querySelectorAll('button')].find((x) => /Use a passkey/.test(x.textContent)); return b && !b.disabled; });
  await pk.tap();
  const err = p.locator('.onboard .error');
  await err.waitFor({ timeout: 20000 });
  const msg = await err.innerText();
  const prompts = await p.evaluate(() => window.__wa);
  await p.waitForTimeout(400); await p.screenshot({ path: `${out}/noprf-390.png`, caret: 'initial' });
  console.log(JSON.stringify({ msg, prompts }));
  assert.equal(prompts, 1, 'a second passkey prompt after the provider showed it has no PRF');
  assert.match(msg, /cannot lock/i); assert.match(msg, /r0 vault/); assert.doesNotMatch(msg, /PRF extension/);
  assert.equal(await pk.count(), 0, 'passkey still offered after it failed for lack of PRF');
  const dev = p.getByRole('button', { name: /^Device key only/ });
  assert.ok(!(await dev.getAttribute('class')).includes('ghost'), 'device key is not the main choice');
  await dev.tap();
  await p.locator('textarea').first().waitFor({ timeout: 60000 });
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, browser: browserName, leftPasskeys: credentials.length }));
} finally { await b.close(); }
