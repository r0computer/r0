// Item 30: a receipt records what the browser checked before sending, and the verify page shows it.
// usage: node tests/browser/checked.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { receiptDetails } from './_acct.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('textarea').fill('Short test for the receipt record');
await p.locator('.send').click();
await p.locator('.msg.assistant .receipt-act').first().waitFor({ timeout: 40000 }); // APP-look: the answer's Receipt
await p.locator('.msg.assistant .receipt-act').first().click(); // APP-look: Receipt in the answer's row
await receiptDetails(p); // APP-look: the downloads stand behind Details
const dl = p.waitForEvent('download');
await p.getByText('Download receipt with conversation').click();
const receipt = fs.readFileSync(await (await dl).path(), 'utf8');
const r = JSON.parse(receipt);
const ck = r.core.checked;
if (!ck) fail('no checked field in receipt');
if (!/(^|,)keylog:(pass|warn)/.test(ck.checks)) fail('keylog not recorded: ' + ck.checks);
if (!ck.keyLog || !/^[0-9a-f]{64}$/.test(ck.keyLog.root)) fail('no key log head recorded');
await p.keyboard.press('Escape');
await p.goto(url + '#/verify');
await p.locator('.page-rows').getByRole('button', { name: 'Paste it instead' }).click(); // APP-rest: the paste box is behind a row
await p.locator('textarea.paste').fill(receipt);
await p.locator('textarea.paste').dispatchEvent('change');
await p.getByText(/Receipt is valid|Receipt failed/).waitFor({ timeout: 30000 });
const text = await p.locator('.page').innerText();
if (!/What was checked before sending/.test(text)) fail('no checked row on verify page');
// U-receiptkey: the demo receipt carries the enclave signature the gateway fetched (so r0 signed it), and the line says
// what a receipt alone shows.
if (!r.core.enclaveSig) fail('no enclave signature in the receipt (the gateway refused it?)');
if (!/Answer signed by the enclave key named in the receipt/.test(text) || !/(only after fetching this enclave signature from the provider|made before r0 checked where enclave signatures come from, so the key rests on the receipt alone)\. Whether the key belongs to the attested enclave is checked by the answer proof file/.test(text)) fail('enclave line: ' + text.split('\n').filter((l) => /nclave/.test(l)).join(' / '));
if (!/key log state in the receipt is part of r0's public key log/.test(text)) fail('no key log consistency row');
await p.locator('.checked-list').evaluate((el) => { el.open = true; });
await p.locator('.checked-list li').first().waitFor({ timeout: 5000 });
const list = await p.locator('.checked-list').innerText();
if (!/keylog: (pass|warn)/.test(list)) fail("recorded list not shown: " + list);
await p.screenshot({ path: `${out}/checked-verify.png`, fullPage: true });
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, checked: ck, rows: text.match(/.*(checked before sending|key log state).*\n.*/g) }, null, 1));
await b.close();
