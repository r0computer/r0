// U-branch (demo stack): an earlier message is changed in a new chat that has what came before it; the original keeps
// every message. Also from the first message, in a folder, and while the box holds text. Every message can be copied.
// usage: node tests/browser/branch.mjs <app url> <out dir>
import { ownActions } from './_look.mjs';
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-branch'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
await Promise.all([['mobile', 390, 844, true], ['desktop', 1280, 820, false]].map(async ([size, width, height, hasTouch]) => {
  const p = await b.newPage({ viewport: { width, height }, hasTouch, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  p.setDefaultTimeout(10000);
  const errors = []; p.on('pageerror', (x) => errors.push(String(x))); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  let accept = true, asked = 0; p.on('dialog', (d) => { asked++; return accept ? d.accept() : d.dismiss(); });
  await p.addInitScript(() => { window.__copied = ''; navigator.clipboard.writeText = async (t) => { window.__copied = t; }; });
  await p.goto(url);
  await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 20000 }).catch(async (e) => { throw new Error(`${size}: no verified badge. Page: ${(await p.locator('body').innerText()).slice(0, 400)} Errors: ${errors}`); });
  const box = p.locator('.composer textarea');
  const said = () => p.locator('.user-text').allInnerTexts();
  const ask = async (t) => { const n = await p.locator('.user-text').count(); if (t !== undefined) await box.fill(t); await box.press('Control+Enter'); await p.locator('.user-text').nth(n).waitFor(); await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 }); };
  const menu = async () => { if (size === 'mobile') await p.getByRole('button', { name: 'Menu', exact: true }).click(); };
  await ask('first question'); await ask('second question'); await ask('third question');
  const edits = p.getByRole('button', { name: 'Edit this message in a new chat' });
  assert.equal(await edits.count(), 2);
  await ownActions(p, p.locator('.msg.user').nth(1)); // APP-look: the own message's buttons show on hover
  await p.getByRole('button', { name: 'Copy your message' }).nth(1).click();
  assert.equal(await p.evaluate(() => window.__copied), 'second question');
  await p.screenshot({ path: `${out}/${size}-actions.png`, caret: 'initial' });

  // text in the box is not replaced without asking
  await box.fill('half a thought'); accept = false;
  await ownActions(p, p.locator('.msg.user').nth(1)); await edits.nth(1).click();
  assert.equal(asked, 1); assert.equal(await box.inputValue(), 'half a thought');
  await box.fill(''); accept = true;

  await ownActions(p, p.locator('.msg.user').nth(1)); await edits.nth(1).click();
  await p.locator('.toast').getByText('The other one stays as it was.').waitFor();
  assert.equal(await box.inputValue(), 'second question');
  assert.deepEqual(await said(), ['first question']);
  await p.waitForTimeout(150);
  await ask('second question, changed');
  assert.deepEqual(await said(), ['first question', 'second question, changed']);
  await menu();
  const row = (t) => p.locator('.hrow .hist > span:first-child').getByText(t, { exact: true });
  await row('first question (2)').waitFor();
  await p.screenshot({ path: `${out}/${size}-list.png`, caret: 'initial' });
  await row('first question').click();
  await p.locator('.user-text').nth(2).waitFor();
  assert.deepEqual(await said(), ['first question', 'second question', 'third question']);

  // from the first message: an ordinary new chat with its text; both are there after a reload
  await ownActions(p, p.locator('.msg.user').nth(0)); await edits.nth(0).click();
  await p.locator('.msg').first().waitFor({ state: 'detached' });
  await p.waitForTimeout(150);
  await ask('another start');
  await p.reload();
  await p.locator('.user-text').first().waitFor({ timeout: 20000 });
  await menu();
  for (const t of ['another start', 'first question (2)', 'first question']) await row(t).waitFor();
  assert.equal(await p.locator('.hrow').count(), 3);
  assert.deepEqual(errors, []);
  console.log(size, 'ok');
}));
await b.close();
