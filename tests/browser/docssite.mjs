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
  await box.locator('button', { hasText: 'Copied' }).waitFor({ timeout: 3000 });
  // NIGHT-49d: each Copy button is named by its sample's first line, and the copy is read out once by a status line
  assert.match(await box.getByRole('button').getAttribute('aria-label'), /^Copy: import \{ R0 \} from '@r0computer\/sdk';$/);
  assert.match(await p.locator('#said[role=status]').textContent(), /^Copied: import \{ R0 \}/);
  const got = await p.evaluate(() => navigator.clipboard.readText());
  assert.ok(got.startsWith("import { R0 } from '@r0computer/sdk';\n\nconst r0 = new R0({ free: true });")); assert.equal(got, await box.locator('code').textContent());
  assert.equal(await p.locator('a[href="https://www.npmjs.com/package/@r0computer/sdk"]').count() > 0, true);
}
// NIGHT-49d: a screen reader on a phone: a skip link first; the closed contents list is not read or reached by Tab
// (it was only slid off screen: every page read all of its links before the text); Contents says open or closed.
{
  const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  await p.goto(at('cli.html'));
  const toc = p.getByRole('navigation', { name: 'Contents' });
  assert.equal(await toc.count(), 0, 'closed contents list is in the accessibility tree');
  await p.keyboard.press('Tab');
  assert.equal(await p.evaluate(() => document.activeElement?.textContent), 'Skip to content', 'first Tab');
  await p.keyboard.press('Enter');
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'content', 'skip link target');
  for (let i = 0; i < 4; i++) { await p.keyboard.press('Tab'); assert.equal(await p.evaluate(() => !!document.activeElement?.closest('#toc')), false, `Tab ${i + 1} reached the closed contents list`); }
  const menu = p.getByRole('button', { name: 'Contents' });
  assert.equal(await menu.getAttribute('aria-expanded'), 'false');
  await menu.click();
  await toc.waitFor();
  assert.equal(await menu.getAttribute('aria-expanded'), 'true');
  assert.equal(await p.evaluate(() => !!document.activeElement?.closest('#toc')), true, 'focus not in the opened list');
  await p.keyboard.press('Escape');
  assert.equal(await menu.getAttribute('aria-expanded'), 'false');
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'menu', 'focus back on Contents');
  await p.waitForTimeout(400);
  assert.equal(await toc.count(), 0, 'contents list still read after closing');
  const names = await p.locator('.code button').evaluateAll((bs) => bs.map((x) => x.getAttribute('aria-label')));
  assert.ok(names.length > 5 && new Set(names).size > names.length / 2 && names.every((n) => /^Copy: \S/.test(n)), `copy button names: ${names.slice(0, 4)}`);
}
// NIGHT-52d: "Increase contrast" on the device. The Contents button's border was 1.3:1 on black and the link underline
// (the only thing that tells a link from text here) 2.8:1; with the setting both are at least 3:1.
{
  const edges = async (contrast) => {
    const p = await (await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, contrast })).newPage();
    await p.goto(at('cli.html'));
    return p.evaluate(() => {
      const L = (c) => { const [r, g, b] = c.match(/[\d.]+/g).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const cr = (c) => (L(c) + 0.05) / 0.05; // on black
      const link = [...document.querySelectorAll('main a')].find((a) => a.textContent.trim() && !a.classList.contains('anchor'));
      return { menu: cr(getComputedStyle(document.getElementById('menu')).borderTopColor), link: cr(getComputedStyle(link).textDecorationColor) };
    });
  };
  const std = await edges('no-preference'), more = await edges('more');
  assert.ok(std.menu < 3, `standard look unchanged (Contents border ${std.menu.toFixed(2)}:1)`);
  assert.ok(more.menu >= 3 && more.link >= 3, `with Increase contrast: Contents border ${more.menu.toFixed(2)}:1, link underline ${more.link.toFixed(2)}:1`);
}
await b.close();
console.log(`ok: ${pages.length} pages, ${samples} code blocks (${browserName})`);
