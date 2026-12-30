// NIGHT-1n (demo stack): a new user on a phone writes a message with a line break. The on-screen keyboard has no
// Shift+Enter, so Return must make a new line there (it used to send half a message); the Send button sends it. On a
// desktop Enter still sends and Shift+Enter is a new line. Usage: node tests/browser/phonereturn.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
async function run(phone) {
  const ctx = await b.newContext({ ...(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium' ? true : undefined } : { viewport: { width: 1280, height: 860 } }), extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.setDefaultTimeout(30000);
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor(); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified|Partly/ }).waitFor();
  const box = p.locator('textarea[aria-label="Message"]');
  const users = () => p.locator('.msg.user').count();
  if (phone) {
    assert.equal(await box.getAttribute('enterkeyhint'), 'enter', 'the keyboard shows Return, not Send');
    await box.tap();
    await p.keyboard.type('First line');
    await p.keyboard.press('Enter');
    await p.keyboard.type('Second line');
    await p.waitForTimeout(500);
    assert.equal(await users(), 0, 'Return sent the message');
    assert.equal(await box.inputValue(), 'First line\nSecond line');
    await p.getByRole('button', { name: 'Send' }).tap();
    await p.locator('.msg.user').first().waitFor();
    const t = await p.locator('.msg.user').first().innerText();
    assert.match(t, /First line\s*\n\s*Second line/, 'both lines sent as one message: ' + t);
    await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
    // a keyboard attached to the phone: Ctrl+Enter still sends
    await box.fill('With a keyboard'); await p.keyboard.press('Control+Enter');
    await p.waitForFunction(() => document.querySelectorAll('.msg.user').length === 2);
  } else {
    assert.equal(await box.getAttribute('enterkeyhint'), 'send');
    await box.click();
    await p.keyboard.type('One'); await p.keyboard.press('Shift+Enter'); await p.keyboard.type('Two');
    assert.equal(await box.inputValue(), 'One\nTwo');
    await p.keyboard.press('Enter');
    await p.locator('.msg.user').first().waitFor();
    assert.match(await p.locator('.msg.user').first().innerText(), /One\s*\n\s*Two/);
  }
  assert.deepEqual(errors, []);
  await ctx.close();
}
await run(true);
const iphoneOnly = process.env.R0_DEVICE === 'iphone'; // every context is an iPhone there
if (!iphoneOnly) await run(false);
await b.close();
console.log(JSON.stringify({ ok: true, browser: browserName, phoneReturnIsNewLine: true, phoneSendButton: true, phoneCtrlEnter: true, desktopEnterSends: !iphoneOnly || 'not in iPhone mode' }));
