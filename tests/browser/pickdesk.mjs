// APP-look four fixes (1): on a computer the model list opens under the model name, whole, inside the window and
// scrollable, and a model can be picked with a real click on what is drawn there. Before, .top-mid (overflow hidden)
// cut the 420 px list to the width of the name; Playwright's click scrolled the hidden box and the tests still passed,
// so this test checks with elementFromPoint that every part it uses is really the top thing on the screen.
// Demo stack with R0_DEMO_MANY=1 (8 models). usage: node tests/browser/pickdesk.mjs <app url> <out dir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/', out = process.argv[3] ?? '/tmp/r0-pickdesk';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
try {
  for (const [w, h] of [[1440, 900], [1100, 760], [1024, 768], [820, 560], [768, 1024]]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
    const p = await ctx.newPage(); p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => errors.push(`${w}: ${e}`));
    await p.goto(url);
    await p.getByText('Skip intro').click();
    await p.getByText('Start without a lock').click();
    await p.locator('.model-btn').waitFor();
    // the demo stack shows the "Demo mode" badge, and .top-mid:has(.badge) lets overflow show; the live top bar (line +
    // name) clips. Clip here as the live app does, so the test sees what a real user sees.
    await p.evaluate(() => document.querySelector('.top-mid').style.setProperty('overflow', 'hidden', 'important'));
    await p.locator('.model-btn').click();
    await p.locator('.picker-list').waitFor();
    await p.waitForFunction(() => document.querySelectorAll('.picker-opt').length >= 8, null, { timeout: 60000 });
    await p.waitForTimeout(250);
    await p.screenshot({ path: `${out}/${browserName}-${w}.png`, caret: 'initial' });
    const g = await p.evaluate(() => {
      const pop = document.querySelector('.picker-pop'), name = document.querySelector('.model-btn');
      const a = pop.getBoundingClientRect(), n = name.getBoundingClientRect();
      // sample a grid inside the list: each point must hit the list itself (nothing cuts or covers it)
      const miss = [];
      for (const fx of [0.05, 0.5, 0.95]) for (const fy of [0.03, 0.5, 0.97]) {
        const x = a.left + a.width * fx, y = a.top + a.height * fy, t = document.elementFromPoint(x, y);
        if (!t || !pop.contains(t)) miss.push(`${Math.round(x)},${Math.round(y)} -> ${t?.className ?? t?.tagName}`);
      }
      const l = document.querySelector('.picker-list');
      return { left: a.left, right: a.right, top: a.top, bottom: a.bottom, width: a.width, nameBottom: n.bottom, nameMid: n.left + n.width / 2,
        vw: document.documentElement.clientWidth, vh: innerHeight, miss, scrollable: l.scrollHeight > l.clientHeight + 1, sh: l.scrollHeight, ch: l.clientHeight };
    });
    const tag = `${w}x${h} ${JSON.stringify(g)}`;
    assert.deepEqual(g.miss, [], 'parts of the list are cut or covered at ' + tag);
    assert.ok(g.width >= Math.min(420, g.vw - 24) - 1, 'list is whole (not cut to the name) at ' + tag);
    assert.ok(g.left >= 11.5 && g.right <= g.vw - 11.5 && g.bottom <= g.vh - 11.5 && g.top >= g.nameBottom, 'inside the window, under the name at ' + tag);
    assert.ok(g.left <= g.nameMid && g.right >= g.nameMid, 'under the model name at ' + tag);
    if (h <= 600) {
      // the short window: the list scrolls inside, and its last row can be reached
      assert.ok(g.scrollable, 'list scrolls at ' + tag);
      await p.locator('.picker-list').hover();
      await p.mouse.wheel(0, 2000);
      await p.waitForFunction(() => { const l = document.querySelector('.picker-list'); return l.scrollTop > 0; });
    }
    // pick another model with a real click on a row that is really drawn there
    const target = p.locator('.picker-opt:not(.sel):not(.off)').last();
    await target.scrollIntoViewIfNeeded();
    const want = (await target.locator('.opt-name').innerText()).split('\n')[0].trim();
    const box = await target.boundingBox();
    const hit = await p.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.picker-opt:not(.sel)'), [box.x + 20, box.y + box.height / 2]);
    assert.ok(hit, `row "${want}" is not the top thing at its place (${w})`);
    await p.mouse.click(box.x + 20, box.y + Math.min(box.height / 2, 14));
    await p.locator('.picker-pop').waitFor({ state: 'detached' });
    const now = (await p.locator('.model-btn .model-name').innerText()).trim();
    assert.ok(want.startsWith(now.replace(/…$/, '')) || now.startsWith(want), `picked "${want}", the name shows "${now}" (${w})`);
    // a long name is cut on the name itself (with "…"), never on the list
    const nm = await p.evaluate(() => { const s = getComputedStyle(document.querySelector('.model-name')); return s.textOverflow + ' ' + s.whiteSpace; });
    assert.equal(nm, 'ellipsis nowrap');
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log('pickdesk ok');
} finally { await b.close(); }
