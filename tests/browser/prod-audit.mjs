// Production check for item 38: an audit file with one answer whose evidence is a recorded real NEAR attestation and
// whose receipt is deliberately unsigned. Expect: binding and attestation pass, the answer fails on its receipt.
// usage: node tests/browser/prod-audit.mjs <app url> <audit.json>
import { chromium } from './_browser.mjs';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(process.argv[2] + '#/verify');
await p.locator('input[type=file]').setInputFiles(process.argv[3]);
await p.getByText(/answers (check out|pass)|answers failed a check/).waitFor({ timeout: 90000 });
await p.locator('.audit-list details').first().evaluate((el) => { el.open = true; });
const t = await p.locator('.audit-result').innerText();
const row = (label) => { const i = t.indexOf(label); return i < 0 ? 'missing' : t.slice(i, i + 200).split('\n')[0]; };
console.log(JSON.stringify({ head: t.split('\n')[0], bindFound: t.includes('The evidence is the check this receipt was made from'), intel: /Hardware quote is signed by Intel/.test(t), errors }));
await b.close();
