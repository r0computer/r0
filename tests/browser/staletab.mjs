// SA-staletab: a tab left open while a new build is deployed. Deploys replace the whole app folder (rsync --delete),
// and the web server answers a missing file with the app page (200, text/html), so code the open tab has not loaded
// yet is gone from the server. This test serves a copy of the build the way production does, opens the app with the
// offline worker on, then "deploys" a build without those files (new worker, files the tab never asked for removed),
// lets the browser pick up the new worker (a second tab opens the app), and then uses the first tab: screens that load
// on demand must still open, and a message must still be sent and checked.
// usage: node tests/browser/staletab.mjs <app url of the demo stack, for its API> <out dir>
import { chromium } from './_browser.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const [stack = 'http://127.0.0.1:14173/', out = '/tmp/r0-staletab'] = process.argv.slice(2);
const DIST = path.resolve(new URL('.', import.meta.url).pathname, '../../packages/app/dist');
const PORT = 14191;
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const A = path.join(out, 'a'), B = path.join(out, 'b');
fs.cpSync(DIST, A, { recursive: true });
let root = A;

const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.txt': 'text/plain' };
const api = new URL(stack);
// Like production nginx: files from the folder, everything else gets index.html with 200; /api/ goes to the gateway.
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname.startsWith('/api/')) {
    const pr = http.request({ host: api.hostname, port: api.port, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    pr.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(pr);
    return;
  }
  let f = path.join(root, decodeURIComponent(u.pathname));
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, 'index.html');
  res.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
const url = `http://127.0.0.1:${PORT}/`;

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
await ctx.addInitScript(() => localStorage.setItem('r0-sw-local', '1'));
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const asked = new Set();
p.on('request', (r) => { const u = new URL(r.url()); if (u.origin === new URL(url).origin) asked.add(u.pathname); });
const done = async (code, m) => { console.log(code ? 'FAIL' : 'PASS', m, code ? errors : ''); await b.close(); srv.close(); process.exit(code); };
const fail = (m) => done(1, m);

await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 60000 });
const shell = () => p.evaluate(() => new Promise((res) => {
  const w = navigator.serviceWorker.controller; if (!w) return res(undefined);
  const ch = new MessageChannel(); ch.port1.onmessage = (e) => res(e.data?.cache); w.postMessage({ type: 'r0-build' }, [ch.port2]); setTimeout(() => res(undefined), 3000);
}));
let first;
for (let i = 0; i < 60 && !(first = await shell()); i++) await p.waitForTimeout(500);
if (!first) await fail('the offline worker never took control of the page');

// The new build: same files minus every app file this tab has not asked for yet, and a worker with a new cache name.
fs.cpSync(A, B, { recursive: true });
const man = JSON.parse(fs.readFileSync(path.join(A, 'asset-manifest.json'), 'utf8'));
const gone = man.filter((f) => f.startsWith('/assets/') && !asked.has(f));
for (const f of gone) fs.rmSync(path.join(B, f));
fs.writeFileSync(path.join(B, 'asset-manifest.json'), JSON.stringify(man.filter((f) => !gone.includes(f))));
fs.writeFileSync(path.join(B, 'sw.js'), fs.readFileSync(path.join(A, 'sw.js'), 'utf8').replace(/r0-shell-[0-9a-z]+/, 'r0-shell-0000newbuild0'));
root = B;
console.log(`deployed: ${gone.length} of ${man.length} files removed`);

// Another tab opens the app: the browser fetches the new worker, which takes over every tab.
const p2 = await ctx.newPage();
await p2.goto(url);
let now;
for (let i = 0; i < 60; i++) { now = await shell(); if (now === 'r0-shell-0000newbuild0') break; await p.waitForTimeout(500); }
if (now !== 'r0-shell-0000newbuild0') await fail(`the new worker did not take over (still ${now})`);
await p2.close();

// Back in the first tab: screens whose code loads on demand.
const res = {};
for (const [hash, title] of [['#/how', 'How r0 keeps your chats private'], ['#/verify', 'Verify an answer receipt'], ['#/status', 'Status'], ['#/launch', 'Launch card']]) {
  await p.evaluate((h) => { location.hash = h; }, hash);
  await p.waitForTimeout(2500);
  const text = await p.locator('main, .page').first().innerText().catch(() => '');
  res[hash] = /could not be loaded|Loading…/.test(text) ? text.slice(0, 160).replace(/\s+/g, ' ') : 'ok';
}
await p.screenshot({ path: path.join(out, 'staletab.png') });
// And the chat: a message is sent, answered and its check sheet opens.
await p.evaluate(() => { location.hash = ''; });
try {
  await p.locator('textarea').fill('A message after the deploy');
  await p.locator('.send').click();
  await p.locator('.msg.assistant').first().getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  await p.locator('.badge').click();
  // APP-look: on the desktop the check sheet opens in the right column (aside.receipt-col), on a phone as a .sheet
  const view = p.locator('.sheet, aside.receipt-col').first();
  await view.waitFor({ timeout: 10000 });
  const sheet = await view.innerText();
  res.chat = /could not|failed to fetch|import/i.test(sheet) ? sheet.slice(0, 200).replace(/\s+/g, ' ') : 'ok';
  await p.keyboard.press('Escape');
} catch (e) { res.chat = `no answer: ${String(e).slice(0, 160)}`; }
await p.screenshot({ path: path.join(out, 'staletab-chat.png') });
// Many deploys later the old build's cache is gone too: a screen not opened yet must say r0 was updated, with Reload.
if (!gone.some((f) => /\/IntegrityPage-/.test(f))) await fail('test set-up: the Verify this app screen was already loaded');
await p.evaluate(async (cur) => { for (const k of await caches.keys()) if (k.startsWith('r0-shell-') && k !== cur) await caches.delete(k); }, 'r0-shell-0000newbuild0');
await p.evaluate(() => { location.hash = '#/integrity'; });
const st = p.locator('.page [role=status]');
await st.filter({ hasText: /updated|could not/ }).waitFor({ timeout: 15000 }).catch(() => {});
const said = (await st.innerText().catch(() => '')).trim();
res.updated = /^r0 was updated while this tab was open/.test(said) && await p.getByRole('button', { name: 'Reload' }).count() ? 'ok' : `said: ${said}`;
await p.screenshot({ path: path.join(out, 'staletab-updated.png') });
console.log(JSON.stringify(res));
const bad = Object.entries(res).filter(([, v]) => v !== 'ok');
if (bad.length) await fail(`screens did not open in the tab that was open during the deploy: ${bad.map(([k]) => k).join(', ')}`);
await done(0, 'every on-demand screen opened in a tab left open across a deploy');
