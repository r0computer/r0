// APP-rest going-live check: the four pages behind the menu open from a link outside the app (docs, proof, receipts,
// the status and key log feeds) for a new visitor, at a phone and a desktop size, on the right part: the page's
// heading, and for the addresses with a second part the row or card it names, open and in view. No page errors.
// Plain demo stack. usage: node tests/browser/outsidelinks.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-outsidelinks';
fs.mkdirSync(out, { recursive: true });

// the status card address the feed links to needs a model id of this stack (made as feedCard() in statusFeed.ts)
let st = '';
for (let i = 0; i < 60 && !st; i++) {
  const j = await (await fetch(new URL('/api/status', url))).json().catch(() => ({}));
  if (j.lastRun) st = j.targets.map((t) => t.id).find((id) => !id.startsWith('provider:')) ?? '';
  else await new Promise((res) => setTimeout(res, 2000));
}
assert.ok(st, 'status round');

const LINKS = [
  ['#/how', 'How r0 keeps your chats private', null],
  ['#/how/providers', 'How r0 keeps your chats private', 'sheet'],
  ['#/verify', 'Verify an answer receipt', null],
  ['#/integrity', 'Verify this app', null],
  ['#/integrity/keylog', 'Verify this app', 'sheet'],
  ['#/status', 'Status', null],
  [`#/status/st-${st.replace(/[^a-zA-Z0-9_-]/g, "-")}`, 'Status', 'card'],
];
const b = await chromium.launch();
const res = [];
for (const [vw, touch] of [[{ width: 390, height: 844 }, true], [{ width: 1440, height: 900 }, false]]) {
  for (const [hash, h1, part] of LINKS) {
    const ctx = await b.newContext({ viewport: vw, hasTouch: touch, isMobile: touch });
    const p = await ctx.newPage();
    const errs = [];
    p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(url + hash);
    await p.getByRole('heading', { name: h1, exact: true }).first().waitFor({ timeout: 20000 });
    if (part) {
      const d = p.getByRole('dialog').last();
      await d.waitFor({ timeout: 20000 });
      if (part === 'card') await d.locator('.scard').waitFor();
      const box = await d.boundingBox();
      assert.ok(box && box.y >= -1 && box.x >= -1 && box.x + box.width <= vw.width + 1, `${hash} at ${vw.width}: dialog in view`);
      // the address goes back to the page, so a step back does not open the row again
      assert.ok(!/\/[a-z0-9-]+\/.+/.test(await p.evaluate(() => location.hash)), `${hash}: address back to the page`);
    } else {
      assert.equal(await p.getByRole('dialog').count(), 0, `${hash} at ${vw.width}: no window over the page`);
    }
    await p.screenshot({ path: `${out}/${vw.width}-${hash.replace(/[#/]+/g, '_')}.png` });
    assert.deepEqual(errs, [], `${hash} at ${vw.width}: page errors`);
    res.push(`${vw.width} ${hash} ok`);
    await ctx.close();
  }
}
await b.close();
console.log(res.join('\n'));
console.log('OUTSIDELINKS OK');
