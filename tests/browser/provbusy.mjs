// NIGHT-1j: a provider that refuses messages as overloaded (GLM 5.3 Flash at NEAR answered every message with 429
// "The service is temporarily overloaded. Please retry with exponential backoff." from 2026-12-23 07:01 UTC on).
// Demo stack with R0_DEMO_SECOND_PROVIDER=1; "#overload" in a message makes provider A refuse it that way.
// (1) a model with the same weights at another provider: that one answers, only it is paid; (2) a model without:
// the plain sentence, credits back; (3) after three refusals in a row the picker tags the model "Busy at provider",
// with the reason (and the screen reader hears it); (4) one answer clears the tag.
// usage: node tests/browser/provbusy.mjs <app url> [out dir]   (R0_BROWSER=webkit R0_DEVICE=iphone for WebKit)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { waitCredits } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-provbusy';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error' && !/50[23]|429/.test(m.text())) errors.push(m.text()); });
const credits = async () => Number((await p.locator('.acct-row').getAttribute('data-credits')).match(/\d+/)[0]);
const idle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
const last = () => p.locator('.msg.assistant').last();
const drawer = async () => { const m = p.getByRole('button', { name: 'Menu', exact: true }); if (await m.isVisible()) await m.click(); };
const newChat = async () => { await drawer(); await p.locator('.drawer').getByRole('button', { name: 'New chat', exact: true }).click(); /* APP-look: the menu's New chat row */ await p.waitForTimeout(300); };
const pick = async (name) => { await p.locator('.model-btn').click(); await p.locator('.picker-opt', { hasText: new RegExp(name) }).click(); await p.waitForTimeout(300); };
const sendText = async (t) => { await p.locator('textarea').fill(t); await p.keyboard.press('Control+Enter'); await p.waitForTimeout(300); await idle(); await p.waitForTimeout(400); };
const done = [];
try {
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode/ }).waitFor({ timeout: 30000 });
  await waitCredits(p, { min: 10 }, 30000);

  // (1) same weights at provider B: it answers; the refused try costs nothing
  await pick('^Demo model \\(simulated');
  let c0 = await credits();
  await sendText('#overload hello');
  await last().locator('.failover').waitFor({ timeout: 30000 });
  assert.match(await last().innerText(), /simulated provider B/);
  assert.equal(await last().locator('.error').count(), 0);
  await p.waitForTimeout(500);
  assert.equal(await credits(), c0 - 1, 'only provider B is paid');
  done.push('overloaded provider: the same model at another provider answered, refused try free');

  // (2) no other provider: the plain sentence, credits back, no provider jargon
  const BUSY = 'Demo model 2 (simulated) is busy at its provider right now, so it did not answer. Your credits were not used. Try again in a few minutes, or pick another model.';
  for (let i = 0; i < 3; i++) {
    await newChat();
    await pick('^Demo model 2');
    c0 = await credits();
    await sendText(`#overload try ${i + 1}`);
    const e = await last().locator('.error').innerText();
    assert.equal(e.trim(), BUSY);
    assert.doesNotMatch(await last().innerText(), /backoff|overloaded/i);
    await p.waitForTimeout(500);
    assert.equal(await credits(), c0, 'credits came back');
  }
  await p.screenshot({ path: `${out}/busy-error-390.png`, caret: 'initial' });
  done.push('no other provider: plain sentence, credits back (3 times)');

  // (3) the picker tags it after a reload (fresh /config)
  await p.reload();
  await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 30000 });
  await p.locator('.model-btn').click();
  const row = p.locator('.picker-opt', { hasText: /^Demo model 2/ });
  await row.locator('.tag.busy').waitFor({ timeout: 10000 });
  assert.equal(await row.locator('.tag.busy').innerText(), 'Busy at provider');
  assert.match(await row.locator('.tag.busy').getAttribute('title'), /^The last 3 messages to this model failed at its provider \(since \d\d:00 UTC on \d{4}-\d\d-\d\d\)\. Credits came back each time\./);
  assert.match(await row.getAttribute('aria-label'), /busy at its provider: The last 3 messages/);
  const other = p.locator('.picker-opt', { hasText: /^Demo model \(simulated/ });
  assert.equal(await other.locator('.tag.busy').count(), 0, 'the model that answered at provider B carries no tag');
  const sw = await p.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(sw <= 390, 'no sideways scroll: ' + sw);
  await p.screenshot({ path: `${out}/busy-picker-390.png`, caret: 'initial' });
  await p.keyboard.press('Escape');
  done.push('picker: "Busy at provider" with the reason, read to screen readers');

  // (4) one answer clears it
  await newChat();
  await pick('^Demo model 2');
  await sendText('hello again');
  assert.equal(await last().locator('.error').count(), 0);
  await p.reload();
  await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 30000 });
  await p.locator('.model-btn').click();
  await p.locator('.picker-opt', { hasText: /^Demo model 2/ }).waitFor();
  assert.equal(await p.locator('.picker-opt .tag.busy').count(), 0, 'tag gone after an answer');
  done.push('an answer clears the tag');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, done }));
} catch (e) {
  await p.screenshot({ path: `${out}/fail.png`, caret: 'initial' }).catch(() => {});
  console.log('FAIL', e.message, errors, done);
  process.exitCode = 1;
} finally { await b.close(); }
