// U-autolock (demo stack, localhost for passkeys): a passkey vault locks from the account menu and by itself after the
// chosen time without use (page clock moved forward), says why, keeps unsent text, and a cancelled passkey prompt gives a
// plain sentence. A device-key vault offers no lock. Deleting with sync on says that other devices are affected.
// usage: node tests/browser/autolock.mjs <app url on localhost> <out dir>
import { chromium } from './_browser.mjs';
import { acctItem, settingsPage } from './_acct.mjs';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
const [url = 'http://localhost:14175/', out = '/tmp/r0-autolock'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch(), errors = [];
const start = async (width, height, passkey) => {
  const ctx = await b.newContext({ viewport: { width, height }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(String(e)));
  let cancelOnce;
  if (passkey) {
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
cancelOnce = () => p.evaluate(() => { const c = navigator.credentials, real = c.get.bind(c); c.get = async () => { c.get = real; throw new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'); }; });
  }
  await p.addInitScript(() => { const real = Date.now; window.__skip = 0; Date.now = () => real() + window.__skip; });
  await p.goto(url); await p.getByText('Skip intro').click();
  await p.getByRole('button', { name: passkey ? /Use a passkey/ : /Start without a lock/ }).click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 15000 });
  return { p, cancelOnce };
};
const menu = async (p) => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };
const skip = (p, min) => p.evaluate((n) => { window.__skip += n * 60000; document.dispatchEvent(new Event('visibilitychange')); }, min);
const locked = (p) => p.getByRole('button', { name: 'Unlock' }).waitFor({ timeout: 5000 });

await Promise.all([['mobile', 390, 844], ['desktop', 1280, 820]].map(async ([size, w, h]) => {
  const { p, cancelOnce } = await start(w, h, true);
  await menu(p); await acctItem(p, 'Lock now'); await locked(p);
  assert.equal(await p.getByText('Locked by itself').count(), 0);
  await cancelOnce();
  await p.getByRole('button', { name: 'Unlock' }).click();
  await p.getByText('The passkey prompt was closed or timed out').waitFor({ timeout: 10000 });
  await p.getByRole('button', { name: 'Unlock' }).click();
  await p.locator('.composer textarea').waitFor({ timeout: 10000 });
  // U-lockanswer: an answer being written is stopped and kept
  await p.locator('.composer textarea').fill('Tell me how the enclave protects this message. '.repeat(6)); await p.locator('.composer .send').click();
  await p.waitForFunction(() => document.querySelector('.send.stop') && (document.querySelector('.msg.assistant .md')?.textContent.length ?? 0) > 5, null, { timeout: 15000, polling: 20 });
  const writing = await p.evaluate(async () => { // in the page: the short demo answer must not end first
    const tick = () => new Promise((r) => setTimeout(r, 0));
    document.querySelector('.acct-row').click(); await tick(); await tick();
    const on = !!document.querySelector('.send.stop');
    [...document.querySelectorAll('#acct-menu [role=menuitem]')].find((x) => x.textContent === 'Lock now').click();
    return on;
  });
  assert.ok(writing, 'the answer ended before the lock'); await locked(p);
  await p.getByRole('button', { name: 'Unlock' }).click(); await p.locator('.composer textarea').waitFor({ timeout: 10000 });
  await menu(p); await p.locator('.history .hist').first().click();
  await p.locator('.msg.assistant').first().waitFor({ timeout: 5000 });
  const kept = await p.locator('.msg.assistant').first().innerText();
  assert.ok(kept.length > 20 && /Stopped/.test(kept), kept);
  await skip(p, 600); await p.waitForTimeout(300);
  assert.equal(await p.getByRole('button', { name: 'Unlock' }).count(), 0, 'locked although the setting is off');
  await menu(p); await settingsPage(p, 'Lock'); // APP-look: Settings > Lock
  await p.getByRole('group', { name: 'Lock by itself' }).getByRole('button', { name: '15 min' }).click();
  await p.screenshot({ path: `${out}/autolock-settings-${size}.png`, caret: 'initial' });
  await p.keyboard.press('Escape');
  await p.locator('.composer textarea').fill('typed but not sent'); await p.keyboard.press('End');
  await skip(p, 14); await p.waitForTimeout(300);
  assert.equal(await p.getByRole('button', { name: 'Unlock' }).count(), 0, 'locked too early');
  await p.keyboard.press('End');
  await skip(p, 16); await locked(p);
  await p.getByText('Locked by itself: r0 was not used for 15 minutes.').waitFor();
  assert.equal(await p.locator('.composer, .history').count(), 0);
  await p.screenshot({ path: `${out}/autolock-locked-${size}.png`, caret: 'initial' });
  await p.getByRole('button', { name: 'Unlock' }).click();
  await p.locator('.composer textarea').waitFor({ timeout: 10000 });
  await p.waitForFunction(() => document.querySelector('.composer textarea').value === 'typed but not sent', null, { timeout: 5000 });
  // Lock now right after typing keeps the text too
  await p.locator('.composer textarea').fill('typed a moment ago'); await menu(p); await acctItem(p, 'Lock now'); await locked(p);
  await p.getByRole('button', { name: 'Unlock' }).click();
  await p.waitForFunction(() => document.querySelector('.composer textarea')?.value === 'typed a moment ago', null, { timeout: 5000 });
  assert.equal(await p.locator('.page-watch').count(), 0);
}));
{
  const { p } = await start(1280, 820, false);
  await menu(p); await p.locator('.acct-row').click();
  assert.equal(await p.getByRole('menuitem', { name: 'Lock now' }).count(), 0);
  await p.keyboard.press('Escape');
  await p.locator('.composer textarea').fill('hello sync'); await p.keyboard.press('Enter');
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 15000 }); await p.locator('.send:not(.stop)').waitFor();
  const asked = []; p.on('dialog', (d) => { asked.push(d.message()); void d.dismiss(); });
  const ask = async () => { await acctItem(p, 'Settings'); await p.getByRole('button', { name: 'Delete all chats' }).click(); await p.waitForTimeout(200); };
  await ask();
  await p.getByRole('dialog').locator('.srow').filter({ hasText: /^\s*Sync between devices/ }).click(); // APP-look: Settings > Sync between devices
  await p.getByRole('button', { name: 'Turn on sync' }).click(); await p.getByText(/Sync is on; last sync/).waitFor({ timeout: 15000 });
  await p.getByRole('dialog').getByRole('button', { name: 'Back', exact: true }).click(); // APP-look: back to the rows, Delete all chats is one of them
  await p.getByRole('button', { name: 'Delete all chats' }).click(); await p.waitForTimeout(200); await p.keyboard.press('Escape');
  await p.locator('.hrow').first().hover(); await p.getByRole('button', { name: 'Options for hello sync' }).click(); await p.getByRole('menuitem', { name: 'Delete' }).click(); await p.waitForTimeout(200);
  assert.deepEqual(asked.map((x) => /other devices/.test(x)), [false, true, true], asked.join(' | '));
}
assert.deepEqual(errors, []);
console.log(JSON.stringify({ ok: true }));
await b.close();
