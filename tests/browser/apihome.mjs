// X3-home: the home page of api.r0.computer. Status line (up, down, none verified), copy buttons, layout, no JavaScript,
// nothing asked from another origin. Without a URL it serves the build the way the web server does: / and /assets/ only.
// Usage: apihome.mjs [url | -] [out dir]
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
const [given = '-', out] = process.argv.slice(2), live = given !== '-';
const dist = new URL('../../packages/apihome/dist/', import.meta.url), TYPE = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2', txt: 'text/plain' };
const st = { code: 200, n: 3 }, missing = [];
const server = http.createServer((q, r) => {
  const p = new URL(q.url, 'http://x').pathname;
  if (p === '/v1/models') { r.writeHead(st.code, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ object: 'list', data: Array.from({ length: st.n }, () => ({})) })); }
  const f = p === '/' ? 'index.html' : /^\/assets\/[\w./-]+$/.test(p) && !p.includes('..') ? p.slice(1) : '';
  if (!f || !fs.existsSync(new URL(f, dist))) { missing.push(p); r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': TYPE[f.split('.').pop()] }); r.end(fs.readFileSync(new URL(f, dist)));
});
if (!live) await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const url = live ? given : `http://127.0.0.1:${server.address().port}/`, origin = new URL(url).origin;
if (out) fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch(), errors = [], asked = [];
const open = async (o) => {
  const c = await b.newContext(o), p = await c.newPage(); p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  p.on('request', (r) => asked.push(r.url()));
  await p.goto(url); return p;
};
for (const width of [320, 390, 1280]) {
  const p = await open({ viewport: { width, height: 844 } });
  await p.locator('#live.on').waitFor();
  assert.match(await p.locator('#live-text').innerText(), live ? /^API is up, \d+ models?$/ : /^API is up, 3 models$/);
  const m = await p.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, small: [...document.querySelectorAll('button, .rows a, nav a, footer a')].filter((e) => e.getBoundingClientRect().height < 43.5).length, font: document.fonts.check('16px "IBM Plex Sans"') }));
  assert.ok(m.over <= 0, `wider than the screen at ${width}: ${m.over}`); assert.equal(m.small, 0); assert.ok(m.font);
  if (out) await p.screenshot({ path: `${out}/api-home-${width}.png`, fullPage: true, caret: 'initial' });
  await p.context().close();
}
{ // copy: the clipboard where the browser allows it, else the text is marked
  const p = await open({ viewport: { width: 390, height: 844 } });
  await p.evaluate(() => { const got = window.got = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { got.push(t); } } }); });
  for (const id of ['base', 'install', 'sample']) { const k = p.locator(`[data-copy=${id}]`); await k.click(); await p.waitForFunction((i) => document.querySelector(`[data-copy=${i}]`).textContent === 'Copied', id); }
  const got = await p.evaluate(() => window.got);
  assert.equal(got[0], 'https://api.r0.computer/v1'); assert.equal(got[1], 'npm install @r0computer/sdk'); assert.equal(got[2].split('\n').length, 6);
  await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
  await p.locator('[data-copy=base]').click();
  await p.waitForFunction(() => String(getSelection()) === 'https://api.r0.computer/v1');
  await p.context().close();
}
if (!live) {
  st.code = 502; let p = await open(); await p.locator('#live.off').waitFor(); assert.equal(await p.locator('#live-text').innerText(), 'API is not answering'); await p.context().close();
  st.code = 200; st.n = 0; p = await open(); await p.locator('#live.on').waitFor(); assert.match(await p.locator('#live-text').innerText(), /no model passes/); await p.context().close();
  assert.deepEqual(missing.filter((x) => x !== '/favicon.ico'), []);
}
{ const p = await open({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } }); assert.ok(await p.getByText('npm install @r0computer/sdk').isVisible()); assert.equal(await p.locator('button:visible').count(), 0); await p.context().close(); }
assert.deepEqual(asked.filter((u) => new URL(u).origin !== origin), []);
assert.deepEqual(errors, []);
console.log('ok', browserName, live ? 'live' : 'local');
await b.close(); server.close();
