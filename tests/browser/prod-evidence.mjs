// Production check for item 32: replays an evidence file in the verify page. usage: node tests/browser/prod-evidence.mjs <app url> <evidence.json>
import { chromium } from './_browser.mjs';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(process.argv[2] + '#/verify');
await p.locator('input[type=file]').setInputFiles(process.argv[3]);
await p.getByText(/Evidence checks out|Evidence failed/).waitFor({ timeout: 60000 });
const t = await p.locator('.evidence-result').innerText();
await p.screenshot({ path: '/tmp/r0t/prod-evidence.png', fullPage: true });
console.log(JSON.stringify({ head: t.split('\n')[0], fails: (t.match(/\n/g) || []).length, errors, gpu: /GPU/.test(t) }));
await b.close();
