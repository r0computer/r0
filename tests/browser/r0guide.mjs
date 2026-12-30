// E2E (demo stack), U-r0guide: "when $r0 on base?" as the first message of a new chat, with no persona chosen, is
// answered with the built-in "r0 guide" persona (decided on the device), labelled "Persona: r0 guide" with one tap to
// turn it off. It is first in the Built in list, is not carried to the next new chat, and an ordinary first message or
// a chosen persona is left alone. 390 px phone.
// Usage: node tests/browser/r0guide.mjs <appUrl> <outDir>
import { tool } from './_look.mjs';
// APP-look: the persona picker and "Manage personas" are behind the plus (Tools > Persona)
const managePersonas = async (p) => { await tool(p, 'Persona'); await p.locator('.tools').getByRole('menuitem', { name: 'Manage personas' }).click(); };
import { chromium } from './_browser.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-r0guide';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 250)}` } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  // what the page encodes before sealing: the system text of each request
  await p.addInitScript(() => { const enc = TextEncoder.prototype.encode; window.__sys = []; TextEncoder.prototype.encode = function (s) { if (typeof s === 'string' && s.includes('"messages"')) { try { const j = JSON.parse(s); for (const m of Array.isArray(j.messages) ? j.messages : []) if (m?.role === 'system' && typeof m.content === 'string') window.__sys.push(m.content); } catch { /* not JSON */ } } return enc.call(this, s); }; });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const box = p.locator('textarea').first(), row = p.locator('.persona-row');
  const idle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  const send = async (t) => { const n = await p.locator('.msg.user').count(); await box.fill(t); await p.locator('.send').click(); await p.waitForFunction((k) => document.querySelectorAll('.msg.user').length > k, n); await idle(); };
  const fresh = async () => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible()) await m.click(); await p.getByRole('button', { name: 'New chat' }).first().click(); await box.waitFor(); };

  // the Built in list starts with the guide
  await managePersonas(p);
  const sheet = p.getByRole('dialog', { name: 'Personas' });
  await sheet.waitFor();
  const builtIn = await sheet.locator('h3:has-text("Built in") + ul.personas > li b').allInnerTexts();
  assert.equal(builtIn[0], 'r0 guide', `built in list: ${builtIn}`);
  await p.keyboard.press('Escape');

  // 1. an ordinary first message: no persona
  await send('How do enclaves work?');
  assert.equal(await row.count(), 0);
  // 2. a new chat whose first message asks about the token
  await fresh();
  await send('when $r0 on base?');
  await row.waitFor();
  assert.match(await row.innerText(), /Persona: r0 guide/);
  assert.equal(await row.getByRole('button', { name: 'Turn off' }).count(), 1);
  assert.match(await p.locator('.msg.assistant').last().innerText(), /persona instructions/);
  const sys = await p.evaluate(() => window.__sys.join('\n---\n'));
  // U-r0guide-2: the owner's four lines, in order (the demo lists no live count)
  assert.match(sys, /\*\*\$R0 is coming to Base, but no date is set yet\.\*\*\n- The date will be posted first by @r0computer\.\n- No contract address exists yet, so any token using the name today is not from r0\.\n- The app is already live: open-weight models in verified hardware, a receipt for every text answer from a Verified model\./);
  await p.screenshot({ path: `${out}/r0guide-on-390.png`, caret: 'initial' });
  await auditOrThrow(p, 'r0 guide 390');
  // 3. one tap turns it off; the next message goes without
  await row.getByRole('button', { name: 'Turn off' }).click();
  await row.waitFor({ state: 'detached' });
  await send('and the app?');
  assert.doesNotMatch(await p.locator('.msg.assistant').last().innerText(), /persona instructions/);
  // a reload keeps it off (stored)
  await p.reload();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.locator('.msg.user').first().waitFor();
  assert.equal(await row.count(), 0, 'turned off is stored');
  // 4. a later message about the token in the same chat does not switch it on
  await send('so when is $r0?');
  assert.equal(await row.count(), 0);
  // 5. r0's choice is not carried to the next new chat; a chosen persona is kept
  await fresh();
  await send('when $r0 on base?');
  await row.waitFor();
  await fresh();
  await send('How are receipts anchored?');
  assert.equal(await row.count(), 0, 'the guide was carried to a new chat');
  await fresh();
  await tool(p, 'Persona');
  await p.locator('.tools [role=menuitemradio]').filter({ hasText: /^Concise/ }).click();
  for (let i = 0; i < 3 && (await p.locator('.tools').count()); i++) { await p.locator('.tools button').first().focus(); await p.keyboard.press('Escape'); await p.waitForTimeout(100); }
  await send('is there an r0 token?');
  await row.waitFor();
  assert.match(await row.innerText(), /Persona: Concise/);
  assert.equal(await row.getByRole('button', { name: 'Turn off' }).count(), 0);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page wider than the screen');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, builtIn }));
} finally { await b.close(); }
