// APP-look intro (app-look/intro/README.md): the films. Each one plays once to its end when its page opens and stays on
// its last frame (no loop, no controls, muted, hidden from screen readers); page 3's right point turns green about
// 2.3 s after its film starts; a tap plays it again. Film 1 and 2 load with the intro, film 3 only once page 2 is open,
// and nobody who has seen the intro loads any of them. With reduced motion, or when the browser refuses to play (an
// iPhone in low power mode), the last picture stands there, nothing moves and no film is fetched.
// Usage: node tests/browser/introfilm.mjs <appUrl> [outDir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-introfilm';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const open = async (opts = {}, init) => {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, ...opts });
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage(); p.setDefaultTimeout(20000); p.on('pageerror', (e) => errors.push(String(e)));
  const films = []; p.on('request', (q) => { const m = /\/intro\/(s\d)\.(mp4|webm)/.exec(q.url()); if (m) films.push(m[1]); });
  await p.goto(url); await p.getByText('Skip intro').waitFor();
  return { p, ctx, films };
};
const shown = (p) => p.locator('.i2-media:not([hidden])');
const r = {};
try {
  // 1. Plays each film to its end, stays on its last frame
  const { p, ctx, films } = await open();
  for (let n = 1; n <= 3; n++) {
    await p.getByText(`Step ${n} of 3`).waitFor();
    const v = shown(p);
    assert.equal(await v.evaluate((e) => e.tagName), 'VIDEO', `page ${n}: a film`);
    const a = await v.evaluate((e) => ({ muted: e.muted, loop: e.loop, controls: e.controls, hidden: e.getAttribute('aria-hidden'), inline: e.playsInline, poster: e.poster.split('/').pop(), srcs: [...e.querySelectorAll('source')].map((s) => s.type) }));
    assert.deepEqual(a, { muted: true, loop: false, controls: false, hidden: 'true', inline: true, poster: `s${n}-first.webp`, srcs: ['video/mp4', 'video/webm'] });
    if (n === 1) assert.deepEqual([...new Set(films)].sort(), ['s1', 's2'], 'film 1 and 2 load with the intro, film 3 not yet');
    if (n === 3) { assert.equal(await p.locator('.i2-line .g.on').count(), 0, 'the right point is grey when film 3 starts'); }
    await p.waitForFunction((n) => { const e = document.querySelector('.i2-media:not([hidden])'); return e && e.ended; }, n, { timeout: 20000 });
    const end = await v.evaluate((e) => ({ t: e.currentTime, d: e.duration, paused: e.paused }));
    assert.ok(end.paused && Math.abs(end.t - end.d) < 0.1, `page ${n}: stays on its last frame`);
    await p.waitForTimeout(600);
    assert.ok(await v.evaluate((e) => e.ended && e.paused), `page ${n}: does not play again by itself`);
    if (n === 3) assert.equal(await p.locator('.i2-line .g.on').count(), 1, 'the right point is green after film 3');
    if (browserName === 'chromium') await p.screenshot({ path: `${out}/end-${n}.png` });
    if (n === 2) assert.ok(films.includes('s3'), 'film 3 loads while page 2 is open');
    if (n < 3) await p.getByRole('button', { name: 'Next', exact: true }).click();
  }
  r.ends = 'all three, last frame kept';
  // the green point waits for the light on the machine: grey right after a replay, green 2.3 s later
  await shown(p).click();
  await p.waitForFunction(() => { const e = document.querySelector('.i2-media:not([hidden])'); return e && !e.paused && e.currentTime > 0; });
  const t0 = Date.now();
  assert.equal(await p.locator('.i2-line .g.on').count(), 0, 'grey again when the film plays again');
  await p.locator('.i2-line .g.on').waitFor({ state: 'attached' });
  const ms = Date.now() - t0; assert.ok(ms > 1700 && ms < 3500, `green after ${ms} ms, expected about 2300`);
  r.replay = `tap plays again, green after ${ms} ms`;
  // a returning visitor loads no film
  await p.getByRole('button', { name: 'Start' }).click(); await p.getByText('Start without a lock').waitFor();
  const before = films.length; const p2 = await ctx.newPage(); const f2 = []; p2.on('request', (q) => /\/intro\//.test(q.url()) && f2.push(q.url()));
  await p2.goto(url); await p2.getByText('Start without a lock').waitFor(); await p2.waitForTimeout(1500);
  assert.deepEqual(f2, [], 'someone who has seen the intro loads no film'); assert.equal(films.length, before);
  r.returning = 'no film';
  await ctx.close();

  // 2. Reduced motion: the last picture of each page, nothing moves, no film fetched
  const red = await open({ reducedMotion: 'reduce' });
  for (let n = 1; n <= 3; n++) {
    await red.p.getByText(`Step ${n} of 3`).waitFor();
    const m = await shown(red.p).evaluate((e) => [e.tagName, e.getAttribute('src')?.split('/').pop(), e.alt]);
    assert.deepEqual(m, ['IMG', `s${n}.webp`, ''], `reduced motion page ${n}: the last picture`);
    if (n === 3) assert.equal(await red.p.locator('.i2-line .g.on').count(), 1, 'reduced motion: green at once');
    if (n < 3) await red.p.getByRole('button', { name: 'Next', exact: true }).click();
  }
  assert.equal(await red.p.locator('video').count(), 0); assert.deepEqual(red.films, [], 'reduced motion fetches no film');
  if (browserName === 'chromium') await red.p.screenshot({ path: `${out}/reduced-3.png` });
  r.reduced = 'last pictures, no film';
  await red.ctx.close();

  // 3. The browser refuses to play (low power mode): the last picture
  const no = await open({}, () => { HTMLMediaElement.prototype.play = function () { return Promise.reject(new DOMException('low power', 'NotAllowedError')); }; });
  await no.p.waitForFunction(() => document.querySelector('.i2-media:not([hidden])')?.tagName === 'IMG');
  assert.equal(await shown(no.p).evaluate((e) => e.getAttribute('src').split('/').pop()), 's1.webp');
  r.refused = 'last picture';
  await no.ctx.close();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, browser: browserName, ...r }));
} finally { await b.close(); }
