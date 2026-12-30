// Item 33: each status card links its latest signed attestation result (EAR JWT); it verifies with the key in /config.
// usage: node tests/browser/ear.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519.js';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const res = {};
for (const [name, vp] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
  const p = await b.newPage({ viewport: vp, acceptDownloads: true });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url + '#/status');
  await p.locator('.sline').first().click(); // APP-rest: a line opens its card in a sheet
  await p.locator('a.ear').first().waitFor({ timeout: 30000 });
  const dl = p.waitForEvent('download');
  await p.locator('a.ear').first().click();
  const jwt = fs.readFileSync(await (await dl).path(), 'utf8').trim();
  const cfg = await (await fetch(new URL('api/config', url))).json();
  const [h, c, s] = jwt.split('.');
  const ok = ed25519.verify(Buffer.from(s, 'base64url'), new TextEncoder().encode(`${h}.${c}`), Buffer.from(cfg.earKey, 'hex'));
  if (!ok) throw new Error('EAR signature does not verify with /config earKey');
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
  if (claims.eat_profile !== 'tag:ietf.org,2026:rats/ear#04') throw new Error('bad profile');
  await p.locator('a.ear').first().scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/ear-status-${name}.png` });
  if (errors.length) throw new Error(errors.join('\n'));
  res[name] = { status: claims.ear_status, submod: Object.keys(claims.submods)[0], links: await p.locator('a.ear').count() };
  await p.close();
}
console.log(JSON.stringify(res));
await b.close();
