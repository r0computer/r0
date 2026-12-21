// Production check for item 35: a proof file whose evidence is a recorded real NEAR attestation and whose receipt is
// deliberately unsigned (so production is not asked to sign a test receipt). Expect: evidence checks out, binding
// passes, receipt fails. usage: node tests/browser/prod-proof.mjs <app url> <proof.json>
import { chromium } from './_browser.mjs';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(process.argv[2] + '#/verify');
await p.locator('input[type=file]').setInputFiles(process.argv[3]);
await p.getByText(/Receipt is valid|Receipt failed/).waitFor({ timeout: 90000 });
await p.getByText(/Evidence checks out|Evidence failed|Evidence does not match/).waitFor({ timeout: 90000 });
const ev = await p.locator('.evidence-result').innerText();
console.log(JSON.stringify({ evidence: ev.split('\n')[0], bind: /The evidence is the check this receipt was made from/.test(ev), receipt: (await p.locator('.page').innerText()).match(/Receipt (is valid|failed a check)/)[0], errors }));
await b.close();
