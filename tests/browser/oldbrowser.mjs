// NIGHT-1ak: a new user on an older phone browser (390 px).
// (a) Safari 16.0-16.3 lacks newer APIs the app touches (Promise.withResolvers, AbortSignal.any, Uint8Array base64,
//     Set methods, groupBy, requestIdleCallback, WebCrypto X25519/Ed25519): with all of them removed, the first answer
//     and its checks still work.
// (b) Safari before 16.4 (iPhone 6s/7/first SE stop at iOS 15) cannot read lookbehind regular expressions, which the
//     app's own code uses: it used to show the intro, then "r0 could not be loaded. Check your connection" with a
//     Try again that never helped. Now a plain page says the browser is too old and what to do, before the intro,
//     without fetching the app and without storing anything.
// (c) A current browser is not turned away.
// usage: node tests/browser/oldbrowser.mjs <app url> [app dist dir, to find the chunks old Safari cannot parse] [--no-send]
// --no-send skips (a) (for production: it sends a message).
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const noSend = process.argv.includes('--no-send');
const [url = 'http://127.0.0.1:14173/', dist = new URL('../../packages/app/dist', import.meta.url).pathname] = process.argv.slice(2).filter((a) => a !== '--no-send');

const SAFARI16 = `(() => {
  delete Promise.withResolvers; delete AbortSignal.any; delete Promise.try;
  for (const k of ['fromBase64','fromHex']) delete Uint8Array[k];
  for (const k of ['toBase64','toHex','setFromBase64','setFromHex']) delete Uint8Array.prototype[k];
  for (const k of ['union','intersection','difference','symmetricDifference','isSubsetOf','isSupersetOf','isDisjointFrom']) delete Set.prototype[k];
  delete Object.groupBy; delete Map.groupBy; delete window.requestIdleCallback; delete window.cancelIdleCallback;
  delete globalThis.Iterator; delete RegExp.escape; delete Array.fromAsync;
  const s = crypto.subtle, bad = (a) => /^(X25519|Ed25519)$/i.test((typeof a === 'string' ? a : a && a.name) || '');
  for (const m of ['generateKey','importKey','deriveBits','deriveKey','sign','verify']) { const f = s[m].bind(s); s[m] = (...x) => x.some(bad) ? Promise.reject(new DOMException('Algorithm: Unrecognized name', 'NotSupportedError')) : f(...x); }
})();`;
// Before 16.4: a lookbehind is a syntax error, in new RegExp() as in the code itself (the chunks are served as throwing).
const SAFARI15 = `(() => { const R = RegExp, no = (a) => /\\(\\?<[=!]/.test(String(a[0] && a[0].source !== undefined ? a[0].source : a[0]));
  const err = () => new SyntaxError('Invalid regular expression: invalid group specifier name');
  window.RegExp = new Proxy(R, { construct(t, a, n) { if (no(a)) throw err(); return Reflect.construct(t, a, n); }, apply(t, s, a) { if (no(a)) throw err(); return Reflect.apply(t, s, a); } });
})();`;
const assets = path.join(dist, 'assets');
// The check's own probe '(?<=a)b' is a string in the first chunk, which every Safari reads; only real uses count.
const unreadable = new Set(fs.readdirSync(assets).filter((f) => f.endsWith('.js') && /\(\?<[=!]|static\{/.test(fs.readFileSync(path.join(assets, f), 'utf8').replaceAll('(?<=a)b', ''))));
assert.ok([...unreadable].some((f) => f.startsWith('App-')), 'the app chunk uses lookbehind (if not, revisit browserSupport.ts)');

const b = await chromium.launch();
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
async function page(init) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  for (const s of init) await ctx.addInitScript(s);
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  const js = []; p.on('request', (r) => { const n = new URL(r.url()).pathname; if (n.endsWith('.js')) js.push(n.split('/').pop()); });
  return { ctx, p, errors, js };
}
const TOO_OLD = /This browser is too old for r0/;
try {
  // (a)
  if (!noSend) {
    const { ctx, p, errors } = await page([SAFARI16]);
    await p.goto(url);
    for (const name of ['Next', 'Next', 'Set up this device']) { const btn = p.getByRole('button', { name, exact: true }); await btn.waitFor({ timeout: 60000 }); await btn.tap(); }
    await p.getByRole('button', { name: /Device key only/ }).tap();
    const box = p.locator('textarea').first(); await box.waitFor({ timeout: 60000 });
    await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 120000 });
    await box.fill('What is a TEE, in one sentence?');
    await p.getByRole('button', { name: /^Send/ }).first().tap();
    await p.getByRole('button', { name: 'Show checks' }).last().waitFor({ timeout: 60000 });
    await p.getByRole('button', { name: 'Show checks' }).last().tap();
    const panel = p.locator('section.vpanel').last(); await panel.waitFor();
    await p.getByText(/r0 signed a receipt for this answer/).last().waitFor({ timeout: 30000 });
    assert.equal(await p.getByText(TOO_OLD).count(), 0, 'Safari 16 profile turned away');
    assert.deepEqual(errors, [], 'page errors on the Safari 16 profile');
    console.log('(a) Safari 16.0-16.3 APIs removed: first answer, checks and receipt ok');
    await ctx.close();
  }
  // (b)
  {
    const { ctx, p, errors, js } = await page([SAFARI16, SAFARI15]);
    await ctx.route(/\/assets\/[^/]+\.js$/, (r) => unreadable.has(new URL(r.request().url()).pathname.split('/').pop())
      ? r.fulfill({ status: 200, contentType: 'text/javascript', body: 'throw new SyntaxError("Invalid regular expression: invalid group specifier name");' }) : r.continue());
    const t0 = Date.now();
    await p.goto(url);
    await p.getByText(TOO_OLD).waitFor({ timeout: 10000 });
    const ms = Date.now() - t0;
    const text = await p.locator('#app').innerText();
    assert.match(text, /Safari 16\.4/); assert.match(text, /Software Update/); assert.match(text, /Nothing was set up or sent/);
    assert.doesNotMatch(text, /Check your connection|changed on the way/, 'blames the connection');
    assert.equal(await p.getByRole('button', { name: 'Next', exact: true }).count(), 0, 'intro shown to a browser that cannot run the app');
    assert.equal(await p.getByRole('button', { name: 'Try again' }).count(), 0, 'a Try again that cannot help');
    await p.waitForTimeout(1500);
    assert.ok(!js.some((f) => f.startsWith('App-')), `fetched the app anyway: ${js.join(' ')}`);
    assert.deepEqual(await p.evaluate(() => Object.keys(localStorage).filter((k) => !/^r0-(text-size|sw-local)/.test(k))), [], 'stored something');
    assert.deepEqual(await p.evaluate(async () => (await indexedDB.databases?.() ?? []).map((d) => d.name)), [], 'made a database');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'sideways scrolling');
    assert.deepEqual(errors, [], 'page errors on the too-old page');
    if (process.env.R0_BROWSER !== 'webkit') { fs.mkdirSync('/tmp/r0t-oldbrowser', { recursive: true }); await p.screenshot({ path: '/tmp/r0t-oldbrowser/too-old.png' }); }
    console.log(`(b) Safari before 16.4: too-old page in ${ms} ms, no intro, app not fetched, nothing stored`);
    await ctx.close();
  }
  // (c)
  {
    const { ctx, p, errors } = await page([]);
    await p.goto(url);
    await p.getByRole('button', { name: 'Next', exact: true }).waitFor({ timeout: 30000 });
    assert.equal(await p.getByText(TOO_OLD).count(), 0, 'a current browser turned away');
    assert.deepEqual(errors, []);
    console.log('(c) current browser: intro as before');
    await ctx.close();
  }
  console.log('oldbrowser: ok');
} finally { await b.close(); }
