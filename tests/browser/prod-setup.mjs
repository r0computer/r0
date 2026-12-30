// U3 (production, nothing set up): the first-run screen shows how many open models passed r0's hardware check.
// usage: node tests/browser/prod-setup.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
const [url = 'https://app.r0.computer/', out = '/tmp/r0-prod-setup'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByRole('button', { name: /Start without a lock|Device key only/ }).waitFor();
const live = p.locator('.live-count');
await live.waitFor({ timeout: 15000 });
const text = await live.innerText();
await p.screenshot({ path: `${out}/setup-live-mobile.png`, caret: 'initial' });
const ok = /^\d+ open models? in verified hardware right now/.test(text) && !errors.length;
console.log(JSON.stringify({ ok, text, errors }));
await b.close();
process.exit(ok ? 0 : 1);
