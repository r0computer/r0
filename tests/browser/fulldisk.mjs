// E2E (demo stack): the device has no room left. A chat that cannot be stored says so, stays on screen, does not block
// anything else and can be saved again; the app also survives the browser dropping its database connection.
// The full disk needs Chromium's quota override; the dropped connection runs in every engine.
// Usage: node tests/browser/fulldisk.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-fulldisk';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
async function start(viewport) {
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  await ctx.addInitScript(() => { // lets the test close the app's own connection, as Safari does in the background
    const o = indexedDB.open.bind(indexedDB); window.__conns = [];
    IDBFactory.prototype.open = function (...a) { const r = o(...a); r.addEventListener('success', () => window.__conns.push(r.result)); return r; };
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('dialog', (d) => d.accept());
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Device key only').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 20000 });
  const box = p.locator('.composer textarea');
  return { ctx, p, box,
    idle: () => p.locator('.send:not(.stop)').waitFor({ timeout: 30000 }),
    ask: async (t) => { await box.fill(t); await p.locator('.send').click(); await p.locator('.send.stop').waitFor(); },
    hist: () => p.locator('.hrow .hist > span:first-child').allTextContents() };
}

async function full(viewport) {
  const h = await start(viewport); const { p } = h;
  await h.ask('AAA formatting'); await h.idle();
  await p.getByRole('button', { name: 'Copy answer' }).waitFor(); await p.waitForTimeout(500);
  const cdp = await h.ctx.newCDPSession(p), origin = new URL(url).origin;
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1000 });
  await p.waitForTimeout(35000); // Chromium looks at the free space again only every 30 s or so
  await h.ask('BBB formatting');
  await h.idle();
  const n = p.locator('.unsaved');
  await n.waitFor({ timeout: 10000 });
  assert.match(await n.innerText(), /not saved/);
  assert.equal(await p.locator('.user-text').count(), 2, 'the chat stays on screen');
  await p.screenshot({ path: `${out}/01-unsaved-${viewport.width}.png`, caret: 'initial' });
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways overflow');
  await n.getByRole('button', { name: 'Save again' }).click();
  await p.waitForTimeout(700);
  assert.equal(await n.count(), 1, 'still full: still said');
  await cdp.send('Storage.overrideQuotaForOrigin', { origin }); // room again (looked at at once when the last figure was too small)
  await n.getByRole('button', { name: 'Save again' }).click();
  await n.waitFor({ state: 'detached' });
  await p.reload();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  if (viewport.width < 760) await p.getByRole('button', { name: 'Menu', exact: true }).click();
  await p.locator('.hrow .hist').filter({ hasText: 'AAA' }).click();
  await p.locator('.msg.assistant').nth(1).waitFor();
  assert.equal(await p.locator('.user-text').count(), 2, 'both messages are stored');
  await h.ctx.close();
}

async function dropped() {
  const h = await start({ width: 1100, height: 700 }); const { p } = h;
  await h.ask('CCC formatting'); await h.idle(); await p.waitForTimeout(500);
  await p.evaluate(() => { for (const d of window.__conns) d.close(); });
  await h.ask('DDD formatting'); await h.idle(); await p.waitForTimeout(500);
  assert.equal(await p.locator('.unsaved').count(), 0);
  // U-keepstorage: Settings says what the browser agreed to
  await p.keyboard.press('Escape');
  await p.locator('.acct-row, [aria-haspopup=menu]').filter({ hasText: /Account/ }).first().click();
  await p.getByRole('menuitem', { name: 'Settings' }).click();
  await p.locator('.keep-storage').scrollIntoViewIfNeeded();
  const kept = await p.locator('.keep-storage').innerText();
  assert.match(kept, /agreed not to delete|may delete it when the device runs low/);
  if (/may delete it/.test(kept)) { await p.getByRole('button', { name: 'Ask the browser to keep it' }).click(); await p.getByText(/agreed not to delete|did not agree/).first().waitFor(); }
  await p.screenshot({ path: `${out}/02-settings-${browserName}.png`, caret: 'initial' });
  await p.reload();
  await p.locator('.hrow .hist').filter({ hasText: 'CCC' }).click();
  await p.locator('.user-text').nth(1).waitFor();
  await h.ctx.close();
}

const jobs = [['dropped', dropped], ...(browserName === 'chromium' ? [['full', () => full({ width: 1100, height: 700 })], ['full phone', () => full({ width: 390, height: 844 })]] : [])];
const res = await Promise.allSettled(jobs.map(([, f]) => f()));
let bad = 0;
res.forEach((r, i) => { if (r.status === 'rejected') { bad++; console.log('FAIL', jobs[i][0], String(r.reason?.message ?? r.reason).slice(0, 500)); } else console.log('ok', jobs[i][0]); });
if (errors.length) { bad++; console.log('page errors:', errors); }
await b.close();
process.exit(bad ? 1 : 0);
