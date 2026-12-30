// E2E (demo stack), U-ttlpast: a disappearing timer counts from the chat's start. Picking 1 hour on a chat that started
// two hours ago used to delete the whole chat a minute later without a word. Now the app asks first; cancel keeps the
// chat and its timer as they were, OK deletes it at once. A timer that ends later asks nothing.
// Usage: node tests/browser/ttlpast.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tool } from './_look.mjs';
// APP-look: the disappearing timer is behind the plus (Tools > Disappearing, a sub page with the four choices); the
// row shows the timer ("Off", "1 week"), and a chat with a timer shows a "Gone in 1 week" chip in the box.
const TTL_LABEL = { null: 'Off', '1h': '1 hour', '1d': '1 day', '1w': '1 week' };
async function closeTools(p) { const t = p.locator('.tools'); for (let i = 0; i < 3 && (await t.count()); i++) { await t.locator('button').first().focus().catch(() => {}); await p.keyboard.press('Escape'); await p.waitForTimeout(100); } await t.waitFor({ state: 'detached' }); }
async function setTtl(p, ttl) { await tool(p, 'Disappearing'); await p.locator('.tools [role=menuitemradio]').filter({ hasText: new RegExp(`^${TTL_LABEL[String(ttl)]}`) }).click(); await closeTools(p); }
async function ttlText(p) { await p.locator('.plus').click(); const v = await p.locator('.tools .tools-row').filter({ hasText: /^Disappearing/ }).locator('.tools-value').innerText(); await closeTools(p); return v; }
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-ttlpast';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1100, height: 760 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
ctx.setDefaultTimeout(10000);
const p = await ctx.newPage();
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
let answer = false; const asked = [];
p.on('dialog', (d) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
const listed = () => p.locator('.hrow .hist').filter({ hasText: 'harbour map' }).count();
try {
  await p.clock.install();
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.locator('.composer textarea').fill('the harbour map');
  await p.locator('.send').click();
  await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
  await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
  await p.waitForTimeout(300);

  // a timer that ends later: no question
  await setTtl(p, '1w');
  assert.deepEqual(asked, []);
  assert.match(await ttlText(p), /^1 week$/);
  await setTtl(p, null);

  await p.clock.setSystemTime(Date.now() + 2 * 3600_000); // the chat is two hours old now
  await setTtl(p, '1h');
  assert.equal(asked.length, 1, 'no question before a timer that has already ended');
  assert.match(asked[0], /started 2 hours ago.*1 hour.*whole chat will be deleted/);
  assert.match(await ttlText(p), /^Off$/, 'cancel must keep the timer off');
  assert.equal(await p.locator('.user-text').filter({ hasText: 'harbour map' }).count(), 1);
  assert.equal(await listed(), 1);

  answer = true;
  await setTtl(p, '1h');
  await p.waitForFunction(() => !document.querySelector('.user-text'), null, { timeout: 3000 });
  // the list follows once the delete is stored (SA-ttldisk: its key is removed first, a moment later under load)
  await p.locator('.hrow .hist').filter({ hasText: 'harbour map' }).waitFor({ state: 'detached', timeout: 3000 });
  assert.equal(await listed(), 0);
  await p.getByText('Chat deleted: its timer had ended.').waitFor({ timeout: 3000 });
  await p.screenshot({ path: `${out}/ttlpast.png`, caret: 'initial' });
  const bad = errors.filter((e) => !/Failed to load resource|net::ERR/.test(e));
  assert.deepEqual(bad, []);
  console.log('PASS ttlpast');
} finally { await b.close(); }
