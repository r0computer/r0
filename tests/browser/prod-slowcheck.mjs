// P3 (production, no message sent): first visit checks and remembers; a second visit on a slowed link labels the
// picker at once (chip "Checking…", tooltip "Verified on this device N min ago, checking again") instead of an unknown state.
// usage: node tests/browser/prod-slowcheck.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
const [url = 'https://app.r0.computer/', out = '/tmp/r0-prod-slowcheck'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.model-btn').waitFor({ timeout: 30000 });
const t0 = Date.now();
// P3e: only the current model is checked at load; opening the picker starts the others
await p.locator('.model-btn').click();
await p.locator('.picker-list').waitFor();
await p.keyboard.press('Escape');
await p.waitForFunction(() => Object.keys(JSON.parse(localStorage.getItem('r0-last-checks') ?? '{}')).length >= 3, null, { timeout: 120000 });
const firstVisit = Date.now() - t0;
let slow = true;
await p.route('**/*', async (r) => { if (slow && r.request().method() === 'POST') await new Promise((ok) => setTimeout(ok, 2500)); r.continue().catch(() => {}); });
await p.reload();
await p.locator('.model-btn').waitFor({ timeout: 60000 }).catch(() => {});
if (await p.getByText(/Start without a lock|Device key only/).first().count()) { await p.getByText(/Start without a lock|Device key only/).first().click(); await p.locator('.model-btn').waitFor({ timeout: 60000 }); }
await p.locator('.model-btn').click();
await p.locator('.picker-list').waitFor();
const labels = await p.locator('.picker-opt .hw').evaluateAll((es) => es.map((e) => `${e.textContent} ${e.getAttribute('title') ?? ''}`.trim()));
await p.screenshot({ path: `${out}/picker-second-visit-mobile.png`, caret: 'initial' });
slow = false;
const ok = labels.some((l) => /Verified on this device|^Verified|Partly verified|Passed r0|Partly passed r0/.test(l)) && labels.filter((l) => /Your device is checking the hardware/.test(l)).length === 0 /* P3c: every offered model carries a server check time */ && !errors.length;
console.log(JSON.stringify({ ok, firstVisitMs: firstVisit, labels, errors }));
await b.close();
process.exit(ok ? 0 : 1);
