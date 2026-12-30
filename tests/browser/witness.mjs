// Item 31: the Verify-this-app page shows the witness check and explains witnesses; the badge details list it.
// usage: node tests/browser/witness.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const res = {};
for (const [name, vp] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  const p = await b.newPage({ viewport: vp, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url + '#/integrity/keylog'); // APP-rest: witnesses are explained in the Public key log row
  await p.getByText('Independent witnesses saw the same key log').first().waitFor({ timeout: 30000 });
  const t = await p.locator('.page').innerText();
  if (!/no independent witness yet \(soon\)/.test(t)) throw new Error('witness skip detail missing');
  if (!/r0 witness/.test(t)) throw new Error('witness explanation missing');
  await p.getByRole('heading', { name: 'Witnesses' }).scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/witness-${name}.png` });
  if (errors.length) throw new Error(errors.join('\n'));
  res[name] = 'ok';
  await p.close();
}
console.log(JSON.stringify(res));
await b.close();
