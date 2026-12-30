// E2E (demo stack), NIGHT-54a: a user who set r0 up on a phone goes on on a laptop. The laptop's first screen offers
// "I already use r0 on another device"; after the lock is chosen, Sync's code field is open and in view. The code on
// the phone breaks only between its groups, a typed look-alike digit is named, and the phone's chat arrives.
// Usage: node tests/browser/secondplace.mjs <appUrl> <outDir>   (R0_BROWSER=webkit R0_DEVICE=iphone for the phone in WebKit)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-secondplace';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const xff = () => ({ 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` });
const watch = (p, n) => { p.on('console', (m) => { if (m.type() === 'error') errors.push(`${n}: ${m.text()}`); }); p.on('pageerror', (e) => errors.push(`${n}: ${e}`)); p.on('dialog', (d) => d.accept()); return p; };
const drawer = async (p) => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };
const ready = (p) => p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });

// ---- the phone: set up, one question, sync on ----
const pc = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, extraHTTPHeaders: xff() });
const P = watch(await pc.newPage(), 'phone');
await P.goto(url);
await P.getByText('Skip intro').click();
await P.getByText('Start without a lock').click();
await ready(P);
await P.locator('textarea').fill('phone question about tomatoes');
await P.locator('.send').click();
await P.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 });
await P.locator('.send:not(.stop)').waitFor({ timeout: 30000 });
await drawer(P); await settingsPage(P, 'Sync between devices'); // APP-look: Sync is a row of Settings
await P.getByRole('button', { name: 'Turn on sync' }).click();
const codeEl = P.getByLabel('Sync code');
const code = (await codeEl.innerText()).trim();
assert.match(code, /^r0sync-([a-z2-7]{4}-){12}[a-z2-7]{4}$/, 'the code reads as one string');
await P.getByText(/Sync is on; last sync/).waitFor({ timeout: 30000 });
await codeEl.scrollIntoViewIfNeeded();
// every group stays on one line: a group split over two lines is misread when typed on the other device
const split = await codeEl.locator('span').evaluateAll((ss) => ss.filter((s) => new Set([...s.getClientRects()].map((r) => Math.round(r.top))).size !== 1).map((s) => s.textContent));
assert.deepEqual(split, [], 'groups split across lines');
const lines = await codeEl.evaluate((e) => new Set([...e.querySelectorAll('span')].map((s) => Math.round(s.getBoundingClientRect().top))).size);
assert.ok(lines >= 2 && lines <= 4, `code in ${lines} lines`);
await P.getByText('"I already use r0 on another device"', { exact: false }).waitFor();
await P.screenshot({ path: `${out}/01-phone-code.png`, caret: 'initial' });

// ---- the laptop: first screen ----
const lc = await b.newContext({ viewport: { width: 1280, height: 800 }, extraHTTPHeaders: xff() });
const L = watch(await lc.newPage(), 'laptop');
await L.goto(url);
await L.getByText('Skip intro').click();
// APP-look: "I already use r0 on another device" is a row of the first screen's "Other ways" sheet
await L.getByRole('button', { name: 'Other ways' }).click();
await L.getByRole('button', { name: 'I already use r0 on another device' }).click();
await L.getByText('Each device has its own lock: choose one above. Then r0 opens Sync').waitFor();
await L.screenshot({ path: `${out}/02-laptop-firstrun.png` });
await L.getByRole('dialog', { name: 'Other ways' }).getByRole('button', { name: 'Close' }).click(); // back to the lock choices
await L.getByText('Start without a lock').click();
await ready(L);
// Settings opened by itself, with the code field focused and in view
const field = L.locator('#sync-code');
await field.waitFor({ timeout: 10000 });
await L.waitForFunction(() => document.activeElement?.id === 'sync-code', null, { timeout: 5000 });
const box = await field.boundingBox();
assert.ok(box && box.y >= 0 && box.y + box.height <= 800, `code field in view (${JSON.stringify(box)})`);
await L.screenshot({ path: `${out}/03-laptop-join.png`, caret: 'initial' });
// typed as read off the phone, with a zero for an o: the wrong place is named
const body = code.slice(7).replace(/-/g, ' ').toUpperCase();
const o = body.indexOf('O');
const typo = o >= 0 ? body.slice(0, o) + '0' + body.slice(o + 1) : body.slice(0, 4) + '0' + body.slice(5);
await field.fill(`RO SYNC ${typo}`);
await L.keyboard.press('Enter');
await L.getByText(/That is not a sync code: .* "0" in group \d+ cannot be in it( \(it is probably the letter o\))?\./).waitFor({ timeout: 10000 });
await L.screenshot({ path: `${out}/04-laptop-typo.png`, caret: 'initial' });
await field.fill(`RO SYNC ${body}`);
await L.keyboard.press('Enter');
await L.getByText(/Sync is on; last sync/).waitFor({ timeout: 30000 });
await L.keyboard.press('Escape');
await L.locator('.history .hist').filter({ hasText: 'phone question about tomatoes' }).first().waitFor({ timeout: 10000 });
await L.screenshot({ path: `${out}/05-laptop-chat.png` });

// a later new device that does not choose it: no sheet opens by itself
const nc = await b.newContext({ viewport: { width: 1280, height: 800 }, extraHTTPHeaders: xff() });
const N = watch(await nc.newPage(), 'plain');
await N.goto(url);
await N.getByText('Skip intro').click();
await N.getByText('Start without a lock').click();
await ready(N);
await N.waitForTimeout(800);
assert.equal(await N.locator('#sync-code').count(), 0, 'no Sync sheet without the choice');

await b.close();
const bad = errors.filter((e) => !/Failed to load resource/.test(e));
assert.deepEqual(bad, [], 'page errors');
console.log('secondplace ok', { code: code.length, lines });
