import { chromium } from './_browser.mjs';
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 390, height: 844 } });
const t0 = Date.now(); const reqs = [];
p.on('requestfinished', (r) => { const t = r.timing(); reqs.push([Date.now() - t0, r.url().replace('https://app.r0.computer', '').slice(0, 50), Math.round(t.responseEnd)]); });
await p.goto('https://app.r0.computer/');
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
const t1 = Date.now(); await p.getByText('Start without a lock').click();
let last = '';
for (let i = 0; i < 120; i++) {
  await p.waitForTimeout(500);
  const s = await p.evaluate(() => [...document.querySelectorAll('.model-btn, .badge, [class*=badge]')].map((e) => e.textContent).join(' | '));
  if (s !== last) { console.log(((Date.now() - t1) / 1000).toFixed(1) + 's', s.slice(0, 160)); last = s; }
  if (/Verified: (hardware|sealed)/.test(s) && i > 6) break;
}
await p.locator('.model-btn').click();
for (let i = 0; i < 120; i++) { const n = await p.locator('.picker-opt .hw.idle').count(); if (!n) { console.log('all checked at', ((Date.now() - t1) / 1000).toFixed(1) + 's'); break; } await p.waitForTimeout(500); }
console.log('requests', reqs.length, 'relay posts', reqs.filter((r) => /relay|ohttp/.test(r[1])).length);
await b.close();
