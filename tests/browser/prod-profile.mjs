// U5 (production gateway, no message sent): where the time of one live model check goes on a throttled phone profile
// (CPU 4x slower, ~1.6 Mbit/s, 150 ms latency). Serves the app from a local build (<dist dir>) on the production
// origin, so the opt-in step trace (globalThis.__r0trace, names and times only) can be read; /api goes to production.
// usage: node tests/browser/prod-profile.mjs <dist dir> [out json] [--fast]   (--fast: no throttling)
import { chromium } from './_browser.mjs';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
const args = process.argv.slice(2); const fast = args.includes('--fast');
const [dist, out] = args.filter((a) => !a.startsWith('--'));
const ORIGIN = 'https://app.r0.computer';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm' };
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
await ctx.route(ORIGIN + '/**', async (route) => {
  const u = new URL(route.request().url());
  if (u.pathname.startsWith('/api/')) return route.continue();
  let f = join(dist, decodeURIComponent(u.pathname));
  if (!existsSync(f) || u.pathname.endsWith('/')) f = join(dist, 'index.html');
  // Delay like the throttled link would (route.fulfill bypasses network emulation): 150 ms + size at 1.6 Mbit/s.
  const body = readFileSync(f);
  if (!fast) await new Promise((ok) => setTimeout(ok, 150 + body.length / (1.6e6 / 8) * 1000));
  route.fulfill({ status: 200, body, headers: { 'content-type': types[extname(f)] ?? 'application/octet-stream' } });
});
await ctx.addInitScript(() => { globalThis.__r0trace = []; });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const cdp = await ctx.newCDPSession(p);
if (!fast) {
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
}
await p.goto(ORIGIN + '/');
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 60000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.model-btn').waitFor({ timeout: 60000 });
const t0 = await p.evaluate(() => performance.now());
for (let i = 0; ; i++) {
  const s = await p.locator('.badge').first().innerText().catch(() => '');
  if (/^(Verified|Partly)/.test(s) && !/checking/i.test(s)) break;
  if (i > 1200) { console.log('FAIL never verified', s, errors); await b.close(); process.exit(1); }
  await p.waitForTimeout(50);
}
const tv = await p.evaluate(() => performance.now());
await p.waitForTimeout(fast ? 3000 : 15000); // let the background checks of other models finish too
const trace = await p.evaluate(() => globalThis.__r0trace);
const model = await p.locator('.model-btn').innerText();
const r = { model, throttled: !fast, startModelVerifiedMs: Math.round(tv), sinceModelButtonMs: Math.round(tv - t0), trace: trace.sort((a, x) => a.start - x.start) };
for (const e of r.trace) console.log(String(e.start).padStart(6), String(e.end - e.start).padStart(6), e.label);
console.log(JSON.stringify({ model: r.model, startModelVerifiedMs: r.startModelVerifiedMs, sinceModelButtonMs: r.sinceModelButtonMs, errors }));
if (out) writeFileSync(out, JSON.stringify(r, null, 2));
await b.close();
process.exit(errors.length ? 1 : 0);
