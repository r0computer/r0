// P6b: on a running app (production included), the How page checks the Chutes provider's public evidence in the
// browser. Sends no message and uses no key. usage: node tests/browser/prod-chutes.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto(url + '#/how');
await p.getByRole('heading', { name: 'Providers' }).waitFor({ timeout: 60000 });
const chu = p.locator('.pcard').filter({ hasText: 'Chutes' });
await chu.getByRole('button', { name: /Check attestation now: Chutes/ }).click();
await chu.locator('.hw').waitFor({ timeout: 120000 });
const t = await chu.innerText();
await chu.screenshot({ path: `${out}/how-chutes.png` });
const lines = t.split('\n').filter((l) => /^(Provider returned|Hardware quote|Enclave is not|Enclave runs|The enclave's certificate|Quote was generated|The report names|Your messages|GPUs are genuine|GPU evidence|Partly|Verified|Not verified|.*limiting)/.test(l));
console.log(JSON.stringify({ ok: !/(^|\n)Verified(\n|$)/.test(t), lines }, null, 1));
await b.close();
