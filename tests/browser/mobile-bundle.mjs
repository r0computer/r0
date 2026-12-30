// Loads the Capacitor bundle (mobile/www) at https://localhost, the Android WebView origin,
// and runs one demo chat against the production API (cross-origin, CORS allowlisted).
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(process.argv[2] ?? 'mobile/www');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.mjs': 'text/javascript' };
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
await ctx.route('https://localhost/**', (route) => {
  let p = new URL(route.request().url()).pathname; if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
  route.fulfill({ status: 200, contentType: types[path.extname(f)] ?? 'application/octet-stream', body: fs.readFileSync(f) });
});
const p = await ctx.newPage();
const errors = [], apiHosts = new Set();
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
p.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) apiHosts.add(u.origin); });
await p.goto('https://localhost/');
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
// APP-look: the state is the line (big on the empty chat); the badge stays only in demo mode
const badgeEl = p.locator('.bigline:not(.k-check), .badge').first();
await badgeEl.waitFor({ timeout: 30000 });
await p.locator('textarea').fill('mobile bundle test');
await p.locator('.send').click();
await p.locator('.meta').first().waitFor({ timeout: 40000 });
const answer = await p.locator('.msg.assistant').last().innerText();
await p.screenshot({ path: '/tmp/r0t/mobile-bundle.png' });
const state = (await p.locator('.badge').count()) ? await p.locator('.badge').innerText() : await p.locator('.miniline').first().getAttribute('aria-label');
console.log(JSON.stringify({ badge: state, apiHosts: [...apiHosts], answer: answer.slice(0, 120), errors }, null, 1));
await b.close();
