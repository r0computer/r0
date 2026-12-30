// Item 40: opt-in app pinning. Serves build A, pins it, then serves build B (same app, one changed file, new root).
// Expect: while pinned the page stays on A; B waits and is not offered while its root is not in r0's key log; once
// the gateway logs B's root, B is offered and "Use the new version" switches to it.
// usage: node tests/browser/pin.mjs <app dist dir> <gateway url> <log manifest file (R0_APP_MANIFEST of the gateway)> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { acctItem } from './_acct.mjs';
const [dist, gw, logManifest, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
const errors = [];

// Build B: a copy of A with a marked page and a new worker cache name; manifest rebuilt with the same formula.
const tmp = fs.mkdtempSync('/tmp/r0pin-');
const A = path.join(tmp, 'a'), B = path.join(tmp, 'b');
fs.cpSync(dist, A, { recursive: true }); fs.cpSync(dist, B, { recursive: true });
fs.writeFileSync(path.join(B, 'index.html'), fs.readFileSync(path.join(B, 'index.html'), 'utf8').replace('</body>', '<!-- r0 pin test build B -->\n</body>'));
fs.writeFileSync(path.join(B, 'sw.js'), fs.readFileSync(path.join(B, 'sw.js'), 'utf8').replace(/r0-shell-[0-9a-f]+/, 'r0-shell-pintestb'));
const files = {};
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const rel = '/' + path.relative(B, p); if (rel !== '/build-manifest.json') files[rel] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } } };
walk(B);
const sorted = Object.keys(files).sort();
const mA = JSON.parse(fs.readFileSync(path.join(A, 'build-manifest.json'), 'utf8'));
const mB = { ...mA, commit: 'b'.repeat(40), root: crypto.createHash('sha256').update(sorted.map((f) => `${files[f]}  ${f}\n`).join('')).digest('hex'), files: Object.fromEntries(sorted.map((f) => [f, files[f]])) };
fs.writeFileSync(path.join(B, 'build-manifest.json'), JSON.stringify(mB, null, 1) + '\n');
if (mB.root === mA.root) fail('B has the same root');

// Static server for A or B, /api proxied to the gateway.
let root = A;
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png' };
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname.startsWith('/api/')) {
    const g = new URL(gw);
    const pr = http.request({ host: g.hostname, port: g.port, path: u.pathname.slice(4) + u.search, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    pr.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(pr);
    return;
  }
  let f = path.join(root, path.normalize(u.pathname));
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, 'index.html');
  res.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => srv.listen(14174, '127.0.0.1', r));
const url = 'http://127.0.0.1:14174/';

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
await ctx.addInitScript(() => { localStorage.setItem('r0-sw-local', '1'); localStorage.setItem('r0-pin-delay-ms', '3000'); });
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(String(e)));
const isB = async () => (await p.content()).includes('r0 pin test build B');
const settings = async () => {
  const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click();
  await acctItem(p, 'Settings');
};
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 30000 }).catch(async () => { await p.reload(); await p.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 30000 }); });
await p.reload();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await settings();
const box = p.getByLabel(/Keep this app version until I accept a new one/);
await box.waitFor({ timeout: 10000 });
if (await box.isDisabled()) fail('pin setting disabled although the worker controls the page');
await box.check();
await p.getByText(`build root ${mA.root.slice(0, 16)}`, { exact: false }).waitFor({ timeout: 5000 });
await box.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/pin-setting.png`, caret: 'initial' });

// Serve B. While pinned the page stays A; B is not offered while its root is not logged.
root = B;
await p.reload();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
if (await isB()) fail('pinned page switched to B on reload');
const bar = p.locator('.pin-bar');
await bar.waitFor({ timeout: 60000 });
const t1 = await bar.innerText();
if (!/waiting, and this browser keeps the current one/.test(t1) || !/not in r0's public key log/.test(t1)) fail('bar before logging: ' + t1);
if (await bar.getByRole('button', { name: 'Use the new version' }).count()) fail('unlogged build offered');
if (!t1.includes(mB.root.slice(0, 16))) fail('bar does not name B root');
await p.screenshot({ path: `${out}/pin-waiting-unlogged.png`, caret: 'initial' });
await bar.getByRole('button', { name: 'Not now' }).click();

// r0 logs B's root (the gateway re-reads its manifest every minute).
fs.writeFileSync(logManifest, JSON.stringify(mB));
const deadline = Date.now() + 90_000;
let logged = false;
while (Date.now() < deadline && !logged) {
  await new Promise((r) => setTimeout(r, 5000));
  const h = await (await fetch(gw + '/keylog/entries?start=0&end=1000')).json().catch(() => ({}));
  logged = (h.entries ?? []).some((e) => e.kind === 'app-build' && e.value === mB.root);
}
if (!logged) fail('gateway did not log B root');
await settings();
await p.getByRole('button', { name: 'Check for a new version' }).click();
const ready = p.locator('.pin-waiting').filter({ hasText: 'A new app version is ready.' });
await ready.waitFor({ timeout: 60000 });
const t2 = await ready.innerText();
if (!/files match its manifest; its root is in r0's public key log/.test(t2)) fail('ready text: ' + t2);
await ready.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/pin-ready.png`, caret: 'initial' });
if (await isB()) fail('switched before accepting');
await ready.getByRole('button', { name: 'Use the new version' }).click();
// The old page is still there for a moment after the click: wait for the new one, not for "a loaded page".
let switched = false;
for (const end = Date.now() + 15_000; !switched && Date.now() < end; await new Promise((r) => setTimeout(r, 100))) switched = await isB().catch(() => false); // (navigating)
if (switched) await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
if (!switched) fail('did not switch to B after accepting');
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, a: mA.root.slice(0, 16), b: mB.root.slice(0, 16), keptWhileUnlogged: true, offeredWhenLogged: true, switched: true }));
await b.close(); srv.close();
