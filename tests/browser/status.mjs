// E2E: public status page (#/status), no unlock needed. Lists each model and the attest-only provider with a
// 24-hour strip (colour + bar height + words), 24 h / 7 d summaries, a table view, and a "Check now on this device"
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

async function open(viewport, touch, hash = '#/status') {
  const ctx = await b.newContext({ viewport, hasTouch: touch });
  const p = await ctx.newPage();
  p.errors = [];
  p.on('pageerror', (e) => p.errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error') p.errors.push(m.text()); });
  await p.goto(url + hash);
  await p.getByRole('heading', { name: 'Status', exact: true }).waitFor();
  await p.locator('.sline').first().waitFor({ timeout: 30000 });
  return p;
}
/** APP-rest: one line per model; a tap opens today's card in a sheet. Returns the card. */
async function card(p, name) {
  await p.locator('.sline').filter({ hasText: name }).first().click();
  const c = p.getByRole('dialog').locator('.scard');
  await c.waitFor();
  return c;
}
const shut = async (p) => { await p.getByRole('dialog').getByRole('button', { name: 'Close' }).click(); await p.getByRole('dialog').waitFor({ state: 'detached' }); };

const p = await open({ width: 1280, height: 900 }, false);
// APP-rest point 4: the result first (machines that answered in the last round, and when), one line per model with its
// word and the last 7 days; today's paragraphs only behind "How this page works"
const first = await p.locator('.page').innerText();
assert.match(first, /\d+ of \d+ machines answered in the last round, (just now|\d+ min ago)/);
assert.doesNotMatch(first, /Every 30 minutes r0 asks each enclave/);
const lines = p.locator('.sline');
for (let i = 0; i < await lines.count(); i++) {
  assert.match(await lines.nth(i).locator('.sl-word').innerText(), /\S/, 'each line has its word');
  assert.equal(await lines.nth(i).locator('.week .cell').count(), 42, 'each line has the last 7 days');
}
const how = await p.locator('.page-rows').getByRole('button', { name: 'How this page works' });
await how.click();
assert.match(await p.getByRole('dialog').innerText(), /Every 30 minutes r0 asks each enclave[\s\S]*status feed \(Atom\)/);
await shut(p);
r.first = `${await lines.count()} lines`;
let demo = await card(p, 'Demo model (simulated)');
assert.match(await demo.innerText(), /Demo \(simulated\)[\s\S]*Demo \(simulated\) in all \d+ checks? in the last 24 hours/);
assert.equal(await demo.locator('.strip .cell').count(), 48);
assert.ok(await demo.locator('.strip .cell.warn').count() >= 1);
assert.match(await demo.locator('.strip').getAttribute('aria-label'), /^Last 24 hours: /);
// table view
await demo.getByRole('button', { name: 'Show as table' }).click();
assert.ok(await demo.locator('table tbody tr').count() >= 1);
assert.match(await demo.locator('table').innerText(), /Time \(your clock\)\s+Result\s+Measurement/);
r.table = 'ok';
await demo.getByRole('button', { name: 'Check now on this device' }).click();
await demo.locator('.hw').filter({ hasText: /Demo/ }).waitFor({ timeout: 30000 });
await shut(p);
const tin = await card(p, 'Tinfoil');
assert.match(await tin.innerText(), /router attestation \(answers soon\)[\s\S]*Verified/);
// own check in this browser
await tin.getByRole('button', { name: 'Check now on this device' }).click();
await tin.locator('.hw').waitFor({ timeout: 60000 });
assert.match(await tin.innerText(), /(Verified|Partly verified)[\s\S]*Sigstore[\s\S]*(AMD-SB-3059|Intel TDX)/);
r.ownCheck = 'Tinfoil verified in hardware; demo labelled demo';
await p.screenshot({ path: `${out}/53-status-desktop.png`, fullPage: true });
await shut(p);
assert.deepEqual(p.errors, []);

// the status feed links each entry to its card (#/status/st-<id>): that address opens the card, closing it goes back
{
  const q = await open({ width: 1280, height: 900 }, false, '#/status/st-demo-llama-sim');
  const c = q.getByRole('dialog').locator('.scard');
  await c.waitFor({ timeout: 30000 });
  assert.match(await c.innerText(), /^Demo model \(simulated\)/);
  await shut(q);
  assert.equal(await q.evaluate(() => location.hash), '#/status');
  await q.context().close();
  r.cardLink = 'opens the card';
}

const m = await open({ width: 390, height: 844 }, true);
assert.ok(await m.evaluate(() => document.documentElement.scrollWidth) <= 390, 'no horizontal scroll');
// At a glance (2026-12-23), now in "How this page works": every model's latest result; a tap on a name opens its card
{
  await m.locator('.page-rows').getByRole('button', { name: 'How this page works' }).click();
  const gl = m.getByRole('dialog').locator('section.glance');
  const nCards = await m.locator('.slines').first().locator('.sline').count();
  const names = gl.locator('.glance-list button');
  assert.equal(await names.count(), nCards, 'one name per model line');
  assert.match(await gl.innerText(), new RegExp(`Latest check of (all ${nCards} models|the 1 model): \\d+ `));
  const texts = await names.allInnerTexts();
  assert.equal(new Set(texts).size, texts.length, 'each name is unambiguous (provider added when a model is at several)');
  const last = names.last();
  const name = await last.innerText();
  await last.click();
  const c = m.getByRole('dialog').locator('.scard');
  await c.waitFor({ timeout: 5000 });
  assert.ok((await c.innerText()).startsWith(name.replace(/ \(.*$/, '')), 'the card of that name');
  assert.equal(await m.evaluate(() => location.hash), '#/status', 'route kept');
  await m.screenshot({ path: `${out}/54b-status-glance.png`, caret: 'initial' });
  r.glance = `${nCards} names, opens ${name}`;
  await shut(m);
}
await m.screenshot({ path: `${out}/54-status-mobile.png`, fullPage: true });
assert.deepEqual(m.errors, []);
r.mobile = 'ok';

// Self-audit 2026-12-23: a check whose connection fails names it in plain words, not the browser's own "Failed to fetch"
{
  const q = await open({ width: 1280, height: 900 }, false);
  await q.route('**/api/relay', (rt) => rt.abort('internetdisconnected'));
  const d = await card(q, 'Demo model (simulated)');
  await d.getByRole('button', { name: 'Check now on this device' }).click();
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
  await q.getByRole('button', { name: /Start without a lock/ }).click(); // setup needs no connection; the chat does
  const st = q.getByRole('status').filter({ hasText: /r0/ }).first();
  await st.waitFor({ timeout: 30000 });
  assert.match(await st.innerText(), want);
  if (how === 'abort') await q.screenshot({ path: `${out}/55-start-unreachable.png`, caret: 'initial' });
  await ctx.close();
}
r.startUnreachable = 'plain sentences';

// Owner, 30 December: the big line said "33 of 33 machines answered", the line under it "5 verified, 29 partly verified,
// 1 unreachable" (35): the second counted every model, also one whose last point is from an earlier round. Both count
// the same round now. Here one model's newest point is unreachable and an hour older than the round.
{
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  const q = await ctx.newPage();
  await q.route('**/api/status', async (rt) => {
    const j = await (await rt.fetch()).json();
    const old = new Date(Date.parse(j.lastRun) - 3600_000).toISOString();
    j.targets.push({ ...j.targets.find((t) => t.kind === 'model'), id: 'old/round-model', name: 'Old round model', points: [{ t: old, state: 'unreachable' }] });
    await rt.fulfill({ json: j });
  });
  await q.goto(url + '#/status');
  await q.locator('.sline').filter({ hasText: 'Old round model' }).waitFor({ timeout: 30000 });
  const [, n, of] = (await q.locator('.page-big').innerText()).match(/(\d+) of (\d+) machines answered/);
  const sub = await q.locator('.page-sub').innerText();
  const sum = [...sub.matchAll(/(\d+) [a-z]/g)].reduce((a, m) => a + Number(m[1]), 0);
  assert.equal(sum, Number(of), `the line under the big one adds up to the round: "${sub}" vs ${n} of ${of}`);
  assert.doesNotMatch(sub, /unreachable/, 'the older unreachable point is not part of the round');
  r.sameRound = `${n} of ${of}; ${sub}`;
  await ctx.close();
}

console.log(JSON.stringify(r, null, 1));
await b.close();
