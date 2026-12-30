// U-speed2 (demo stack): how smoothly a long answer appears on a phone-size page. The demo model streams the essay at
// a real model's rate ("#rate60" = 60 pieces a second); the page records each change of the answer's visible text,
// every animation frame and (Chromium) long tasks. Prints one JSON line; with --check it fails when text waits too long.
// usage: node tests/browser/streamflow.mjs <app url> [--rate 60] [--times 1] [--cpu 4] [--net none|4g|slow] [--pace on|off] [--runs 2] [--check]
//   R0_BROWSER=webkit R0_DEVICE=iphone node tests/browser/streamflow.mjs http://127.0.0.1:14173/
import { chromium, browserName } from './_browser.mjs';
const argv = process.argv.slice(2);
const flag = (k, d) => { const i = argv.indexOf('--' + k); if (i < 0) return d; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const check = argv.includes('--check'); if (check) argv.splice(argv.indexOf('--check'), 1);
const rate = Number(flag('rate', 60)), cpu = Number(flag('cpu', browserName === 'chromium' ? 4 : 1)), pace = flag('pace', 'on'), runs = Number(flag('runs', 2)), net = flag('net', 'none'), times = Number(flag('times', 1));
const [url = 'http://127.0.0.1:14173/'] = argv;

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
let bytesIn = 0;
if (browserName === 'chromium') {
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Network.enable');
  cdp.on('Network.dataReceived', (e) => { bytesIn += e.encodedDataLength || e.dataLength; });
  // same profiles as prod-speed.mjs: 4G (70 ms, 9 Mbit/s down) and a slow link (150 ms, 1.6 Mbit/s down)
  const prof = { '4g': { latency: 70, downloadThroughput: 9e6 / 8, uploadThroughput: 3e6 / 8 }, slow: { latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 } }[net];
  if (prof) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...prof });
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
}
await p.addInitScript((on) => { try { localStorage.setItem('r0-pace', on === 'on' ? '1' : '0'); } catch {} }, pace);
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });

const q = (a) => { const s = [...a].sort((x, y) => x - y); return (f) => (s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(f * s.length))]) : null); };
const results = [];
for (let n = 0; n < runs; n++) {
  await p.locator('textarea').fill(`essay test #rate${rate}${times > 1 ? ` #times${times}` : ''}`);
  await p.evaluate((n) => {
    const w = (window.__flow = { t0: 0, changes: [], frames: [], long: 0, n });
    let last = -1, prev = 0, on = true;
    const text = () => document.querySelectorAll('.msg.assistant')[n]?.querySelector('.md')?.textContent?.length ?? 0;
    new MutationObserver(() => { const l = text(); if (l !== last) { last = l; if (l > 0) w.changes.push([performance.now(), l]); } }).observe(document.body, { subtree: true, childList: true, characterData: true });
    const frame = (t) => { if (prev) w.frames.push(t - prev); prev = t; if (on) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    w.stop = () => { on = false; };
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) w.long += e.duration; }).observe({ type: 'longtask' }); } catch {}
  }, n);
  const b0 = bytesIn;
  await p.evaluate(() => { window.__flow.t0 = performance.now(); });
  await p.locator('.send').click();
  await p.locator('.msg.assistant').nth(n).getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 120000 });
  const w = await p.evaluate(() => { const w = window.__flow; w.stop(); w.end = performance.now(); return w; });
  const ch = w.changes, first = ch[0]?.[0], lastT = ch.at(-1)?.[0];
  const gaps = ch.slice(1).map((c, i) => c[0] - ch[i][0]);
  const g = q(gaps), f = q(w.frames);
  results.push({ firstWordMs: first ? Math.round(first - w.t0) : null, streamMs: first ? Math.round(lastT - first) : null, updates: ch.length, chars: ch.at(-1)?.[1] ?? 0,
    gapMedian: g(0.5), gapP95: g(0.95), gapMax: g(1), framesOver100: w.frames.filter((x) => x > 100).length, frameP95: f(0.95), frameMax: f(1), longTaskMs: Math.round(w.long), kb: Math.round((bytesIn - b0) / 1024), doneMs: Math.round(w.end - w.t0) });
  await p.locator('.send:not(.stop)').waitFor();
}
await b.close();
const out = { browser: browserName, cpu, net, rate, times, pace, runs: results };
console.log(JSON.stringify(out));
if (errors.length) await fail('page errors');
// At 60 pieces a second, text should change at least every 0.25 s (95%) and never wait 1 s.
if (check && results.some((r) => !r.firstWordMs || r.gapP95 > 250 || r.gapMax > 1000)) { console.log('FAIL text waited too long'); process.exit(1); }
