// X3-docs: every page of docs.r0.computer as a reader sees it, on a phone and a desktop: code samples are code blocks
// (not text with ``` in it), nothing is wider than the screen, no script errors, and Copy gives the sample as written.
// usage: node tests/browser/docssite.mjs <docs url, e.g. https://docs.r0.computer/>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const base = process.argv[2]; if (!base) { console.error('usage: docssite.mjs <docs url>'); process.exit(1); }
const b = await chromium.launch(), at = (p) => new URL(p, base).href;
const first = await (await b.newContext()).newPage(); await first.goto(at('index.html'));
const pages = [...new Set(await first.locator('aside a').evaluateAll((els) => els.map((e) => e.getAttribute('href').split('#')[0]).filter((h) => /^[a-z-]+\.html$/.test(h))))];
assert.ok(pages.length >= 15, `only ${pages.length} pages in the sidebar`);
let samples = 0;
await Promise.all([390, 1280].map(async (width) => {
  const p = await (await b.newContext({ viewport: { width, height: 844 } })).newPage(), errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  for (const page of pages) {
    await p.goto(at(page));
    const r = await p.evaluate(() => ({ raw: document.querySelector('main').textContent.includes('```'), wide: document.documentElement.scrollWidth - innerWidth, pre: document.querySelectorAll('.code pre').length, copy: document.querySelectorAll('.code button').length }));
    assert.equal(r.raw, false, `${page}: a code block shows as text`); assert.ok(r.wide <= 0, `${page} at ${width}: ${r.wide} px too wide`);
    if (width === 390) samples += r.pre;
    if (await p.evaluate(() => !!navigator.clipboard)) assert.equal(r.copy, r.pre, `${page}: copy buttons`);
  }
  if (width === 390) {
    await p.goto(at('index.html')); // the first page stays an overview: everything else is on Features
    const h = await p.evaluate(() => document.documentElement.scrollHeight); assert.ok(h < 5000, `the overview is ${h} px long on a phone`);
  }
  assert.deepEqual(errs, []);
}));
assert.ok(samples >= 30, `only ${samples} code blocks`);
if (browserName === 'chromium') {
  const c = await b.newContext(); await c.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(base).origin });
  const p = await c.newPage(); await p.goto(at('build.html'));
  const box = p.locator('.code', { hasText: 'free: true' }).first(); await box.getByRole('button').click();
  await box.getByRole('button', { name: 'Copied' }).waitFor({ timeout: 3000 });
  const got = await p.evaluate(() => navigator.clipboard.readText());
  assert.ok(got.startsWith("import { R0 } from '@r0computer/sdk';\n\nconst r0 = new R0({ free: true });")); assert.equal(got, await box.locator('code').textContent());
  assert.equal(await p.locator('a[href="https://www.npmjs.com/package/@r0computer/sdk"]').count() > 0, true);
}
await b.close();
console.log(`ok: ${pages.length} pages, ${samples} code blocks (${browserName})`);
