// E2E: public status page (#/status), no unlock needed. Lists each model and the attest-only provider with a
// 24-hour strip (colour + bar height + words), 24 h / 7 d summaries, a table view, and a "Check now in this browser"
// button that runs the browser's own attestation check. Usage: node tests/browser/status.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-status';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const r = {};

// wait until the gateway has finished its first status round
for (let i = 0; i < 60; i++) {
  const j = await (await fetch(new URL('/api/status', url))).json().catch(() => ({}));
  if (j.lastRun) { r.firstRound = `${j.targets.length} targets`; break; }
  await new Promise((res) => setTimeout(res, 2000));
}

async function open(viewport, touch) {
  const ctx = await b.newContext({ viewport, hasTouch: touch });
  const p = await ctx.newPage();
  p.errors = [];
  p.on('pageerror', (e) => p.errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') p.errors.push(m.text()); });
  await p.goto(url + '#/status');
  await p.getByRole('heading', { name: 'Status', exact: true }).waitFor();
  await p.locator('.scard').first().waitFor({ timeout: 30000 });
  return p;
}

const p = await open({ width: 1280, height: 900 }, false);
const cards = p.locator('.scard');
const demo = cards.filter({ hasText: 'Demo model (simulated)' }).first();
assert.match(await demo.innerText(), /Demo \(simulated\)[\s\S]*Demo \(simulated\) in all \d+ checks? in the last 24 hours/);
assert.equal(await demo.locator('.strip .cell').count(), 48);
assert.ok(await demo.locator('.strip .cell.warn').count() >= 1);
assert.match(await demo.locator('.strip').getAttribute('aria-label'), /^Last 24 hours: /);
const tin = cards.filter({ hasText: 'Tinfoil' });
assert.match(await tin.innerText(), /router attestation \(answers soon\)[\s\S]*Verified/);
r.cards = await cards.count();

// table view
await demo.getByRole('button', { name: 'Show as table' }).click();
assert.ok(await demo.locator('table tbody tr').count() >= 1);
assert.match(await demo.locator('table').innerText(), /Time \(your clock\)\s+Result\s+Measurement/);
r.table = 'ok';

// own check in this browser
await tin.getByRole('button', { name: 'Check now in this browser' }).click();
await tin.locator('.hw').waitFor({ timeout: 60000 });
assert.match(await tin.innerText(), /(Verified|Partly verified)[\s\S]*Sigstore[\s\S]*(AMD-SB-3059|Intel TDX)/);
await demo.getByRole('button', { name: 'Check now in this browser' }).click();
await demo.locator('.hw').filter({ hasText: /Demo/ }).waitFor({ timeout: 30000 });
r.ownCheck = 'Tinfoil verified in hardware; demo labelled demo';
await p.screenshot({ path: `${out}/53-status-desktop.png`, fullPage: true });
assert.deepEqual(p.errors, []);

const m = await open({ width: 390, height: 844 }, true);
assert.ok(await m.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no horizontal scroll');
// At a glance (2026-12-23): every model's latest result above the cards; a tap on a name lands on its card
{
  const gl = m.locator('section.glance');
  const nCards = await m.locator('.plist').first().locator('.scard').count();
  const names = gl.locator('.glance-list button');
  assert.equal(await names.count(), nCards, 'one name per model card');
  assert.match(await gl.innerText(), new RegExp(`Latest check of (all ${nCards} models|the 1 model): \\d+ `));
  const last = names.last();
  const name = await last.innerText();
  await last.click();
  await m.waitForFunction((n) => { const a = document.activeElement; return a?.classList.contains('scard') && a.innerText.startsWith(n) && Math.abs(a.getBoundingClientRect().top) < 40; }, name, { timeout: 5000 });
  assert.equal(await m.evaluate(() => location.hash), '#/status', 'route kept');
  await m.screenshot({ path: `${out}/54b-status-glance.png`, caret: 'initial' });
  const texts = await names.allInnerTexts();
  assert.equal(new Set(texts).size, texts.length, 'each name is unambiguous (provider added when a model is at several)');
  r.glance = `${nCards} names, jump to ${name}`;
  await m.evaluate(() => scrollTo(0, 0));
}
await m.screenshot({ path: `${out}/54-status-mobile.png`, fullPage: true });
assert.deepEqual(m.errors, []);
r.mobile = 'ok';

// Self-audit 2026-12-23: a check whose connection fails names it in plain words, not the browser's own "Failed to fetch"
{
  const q = await open({ width: 1280, height: 900 }, false);
  await q.route('**/api/relay', (rt) => rt.abort('internetdisconnected'));
  const d = q.locator('.scard').filter({ hasText: 'Demo model (simulated)' }).first();
  await d.getByRole('button', { name: 'Check now in this browser' }).click();
  await d.locator('.hw').waitFor({ timeout: 60000 });
  const t = await d.innerText();
  assert.match(t, /Not checked yet[\s\S]*r0 could not be reached\. Check your connection and try again\./);
  assert.doesNotMatch(t, /Failed to fetch|Load failed|NetworkError/);
  await q.context().close();
  r.checkOffline = 'plain sentence';
}
// ... and so does the first screen when the app's settings cannot be fetched (connection lost, or the server answers 503)
for (const [how, want] of [['abort', /^r0 could not be reached\. Check your connection and try again\./], ['503', /^r0 is not answering right now \(error 503\)\. Try again in a minute\./]]) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => localStorage.setItem('r0-onboarded-v1', '1')); // past the intro
  const q = await ctx.newPage();
  await q.route('**/api/config', (rt) => how === 'abort' ? rt.abort('internetdisconnected') : rt.fulfill({ status: 503, body: 'busy' }));
  await q.goto(url);
  await q.getByRole('button', { name: /Device key only/ }).click(); // setup needs no connection; the chat does
  const st = q.getByRole('status').filter({ hasText: /r0/ }).first();
  await st.waitFor({ timeout: 30000 });
  assert.match(await st.innerText(), want);
  if (how === 'abort') await q.screenshot({ path: `${out}/55-start-unreachable.png`, caret: 'initial' });
  await ctx.close();
}
r.startUnreachable = 'plain sentences';

console.log(JSON.stringify(r, null, 1));
await b.close();
