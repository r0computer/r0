// U4 (demo stack): time to a usable first message for a returning user on a throttled phone profile
// (CPU 4x slower, ~1.6 Mbit/s down, 150 ms latency). Measures: script bytes on the lock screen, time from tapping
// Unlock to the "Verified" badge, and time from sending "hi" to the first words of the answer.
// Also checks that a lazily loaded info page has its h1 while its code is still loading.
// Passkey vault (virtual PRF authenticator), so the lock screen waits for the user's tap; needs localhost.
// usage: node tests/browser/firstanswer.mjs <app url on localhost> [out json] [--no-send]  (--no-send: production, no message)   (prints JSON; exits 1 on a failed check)
import { chromium } from './_browser.mjs';
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2); const noSend = args.includes('--no-send');
const [url = 'http://localhost:14173/', out] = args.filter((a) => a !== '--no-send');
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
const cdp = await ctx.newCDPSession(p);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
await cdp.send('Network.enable');
await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }); // a cold start after an app update
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 });
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
let scriptBytes = 0; const counting = { on: false };
cdp.on('Network.loadingFinished', (e) => { if (counting.on) scriptBytes += e.encodedDataLength; });
const r = {};
// First run: make a passkey vault.
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 60000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByRole('button', { name: /Use a passkey/ }).click();
await p.locator('.model-btn').waitFor({ timeout: 60000 });
// The first run's free daily credits are in the vault before we leave (a returning user has credits).
if (!noSend) await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 120000 });
// Returning user: reload, lock screen, the user takes ~1.5 s to tap Unlock.
counting.on = true;
await p.reload();
await p.getByRole('button', { name: 'Unlock' }).waitFor({ timeout: 60000 });
r.lockScreenBytes = scriptBytes;
await p.waitForTimeout(1500);
const t0 = Date.now();
await p.getByRole('button', { name: 'Unlock' }).click();
await p.locator('.model-btn').waitFor({ timeout: 60000 });
for (let i = 0; ; i++) {
  const s = await p.locator('.badge').first().innerText().catch(() => '');
  if (/^(Verified|Demo mode)/.test(s) && !/checking/i.test(s)) break;
  if (i > 600) await fail('never verified: ' + s);
  await p.waitForTimeout(50);
}
r.unlockToVerifiedMs = Date.now() - t0;
if (!noSend) {
const box = p.locator('textarea').first();
await box.fill('hi');
const t1 = Date.now();
await box.press('Enter');
for (let i = 0; ; i++) {
  const n = await p.locator('.msg.assistant, .assistant').last().innerText().catch(() => '');
  if (n.trim().length > 3) break;
  if (i > 600) await fail('no answer');
  await p.waitForTimeout(50);
}
r.sendToFirstWordsMs = Date.now() - t1;
r.unlockToFirstWordsMs = Date.now() - t0;
}
counting.on = false;
// Lazy info page: the heading is there at once, even while its code downloads.
const p2 = await ctx.newPage();
await p2.route('**/assets/StatusPage*', async (route) => { await new Promise((ok) => setTimeout(ok, 3000)); route.continue().catch(() => {}); });
await p2.goto(url + '#/status').catch(() => {});
await p2.waitForTimeout(800);
r.statusH1 = await p2.locator('h1').first().innerText().catch(() => '');
await p2.close();
console.log(JSON.stringify(r));
if (out) writeFileSync(out, JSON.stringify(r, null, 2));
if (errors.length) await fail('page errors');
if (r.statusH1 !== 'Status') await fail('lazy status page has no h1 while loading');
if (!noSend && r.unlockToVerifiedMs > 1000) await fail('model check not started before unlock');
await b.close();
