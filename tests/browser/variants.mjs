// U-variants: a model served by several enclaves shows "Runs on N enclave variants" on the status page, each with its
// short measurement, first/last seen and firmware; a model with one variant shows no such line.
// usage:
//   R0_PV_PORT=14174 R0_GW_PORT=18788 bash scripts/demo-stack.sh start      (wait for the first status round)
//   node tests/browser/variants.mjs --seed /tmp/r0t-data-14174                (stack stopped first; adds a 2nd variant)
//   R0_KEEP_DATA=1 R0_PV_PORT=14174 R0_GW_PORT=18788 bash scripts/demo-stack.sh start
//   node tests/browser/variants.mjs http://127.0.0.1:14174/ /tmp/r0-variants
import fs from 'node:fs';
import assert from 'node:assert/strict';

if (process.argv[2] === '--seed') {
  const f = `${process.argv[3]}/status.json`, j = JSON.parse(fs.readFileSync(f, 'utf8'));
  const t = Object.values(j.targets).find((x) => x.kind === 'model' && x.variants);
  assert.ok(t, 'no model with a variant yet: let the first status round finish before stopping the stack');
  const t0 = new Date(Date.now() - 3600_000).toISOString();
  t.variants['ee'.repeat(48)] = { first: t0, last: t0, gpu: 'driver 595.71.05, VBIOS 98.02.8D.00.01', tdx: 'TDX_01 SVN 14, MRSEAM 346bc77a1846cac2' };
  fs.writeFileSync(f, JSON.stringify(j));
  console.log(JSON.stringify({ seeded: t.id }));
  process.exit(0);
}

const { chromium } = await import('./_browser.mjs');
const [url = 'http://127.0.0.1:14174/', out = '/tmp/r0-variants'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const st = await (await fetch(new URL('/api/status', url))).json();
const multi = st.targets.filter((t) => (t.variants?.length ?? 0) > 1);
assert.equal(multi.length, 1, 'exactly the seeded model has two variants');
assert.deepEqual(multi[0].variants.map((v) => v.m).includes('ee'.repeat(8)), true);
assert.ok(st.targets.every((t) => !('recent' in t)), 'internal value sets stay private');

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url + '#/status');
await p.locator('.scard').first().waitFor({ timeout: 30000 });
const v = p.locator('details.variants');
await v.first().waitFor({ timeout: 15000 });
assert.equal(await v.count(), 1, 'one card with variants');
await v.locator('summary').click();
const text = await v.innerText();
assert.match(text, /Runs on 2 enclave variants \(last 7 days\)/);
assert.match(text, /eeeeeeeeeeeeeeee…/);
assert.match(text, /first seen .* last seen/);
assert.match(text, /TDX module: TDX_01 SVN 14/);
// fits a phone: nothing wider than the card
const over = await v.evaluate((el) => el.scrollWidth - el.clientWidth);
assert.ok(over <= 1, `variants list overflows by ${over}px`);
await v.screenshot({ path: `${out}/status-variants.png`, caret: 'initial' });
assert.deepEqual(errors, []);
await b.close();
console.log(JSON.stringify({ ok: true, model: multi[0].id }));
