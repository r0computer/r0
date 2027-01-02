// Item 41: r0's engine block list is in its public key log. Writes a block into the gateway's block file, waits for
// the gateway to log it, and checks that the "Verify this app" page lists the logged block (engine-block entry).
// usage: node tests/browser/blocklog.mjs <app url> <gateway url, no / at the end> <gateway data dir> <out dir>
import { chromium } from './_browser.mjs';
import { pageRow } from './_look.mjs';
import fs from 'node:fs';
import path from 'node:path';
const [url, gw, data, out] = process.argv.slice(2);
const fail = (m) => { console.log('FAIL', m); process.exit(1); };
const commit = 'ab'.repeat(20);
fs.writeFileSync(path.join(data, 'engine-blocks.json'), JSON.stringify([{ kind: 'vLLM', commit, reason: 'test advisory', since: '2026-12-19' }]));
let found;
for (let i = 0; i < 20 && !found; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  const h = await (await fetch(gw + '/keylog/head')).json();
  const e = await (await fetch(`${gw}/keylog/entries?start=0&end=${h.size}`)).json();
  found = e.entries.find((x) => x.kind === 'engine-block' && x.value.includes(commit));
}
if (!found) fail('block not logged');
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto(url + '#/integrity');
await pageRow(p, 'All entries'); // APP-rest: the key log's entries stand behind the row "All entries"
const li = p.locator('li').filter({ hasText: 'engine-block (blocked inference build)' });
await li.first().waitFor({ state: 'attached', timeout: 60000 });
await li.first().evaluate((el) => { for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true; });
const t = await li.first().textContent();
if (!t.includes(commit) || !t.includes('test advisory')) fail('entry text: ' + t);
await li.first().scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/blocklog-integrity.png` });
console.log(JSON.stringify({ ok: true, entry: found.value }));
await b.close();
