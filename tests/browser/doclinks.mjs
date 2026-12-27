// Item 50: every check line links to the docs section that explains it (verification sheet, per-answer panel,
// Verify this app). Links open in a new tab and point at docs.r0.computer.
// usage: node tests/browser/doclinks.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
const linksIn = async (sel) => {
  const lines = await p.locator(`${sel} > li`).count();
  const links = await p.locator(`${sel} > li a.doclink`).evaluateAll((as) => as.map((a) => ({ href: a.href, target: a.target, rel: a.rel, label: a.getAttribute('aria-label') })));
  if (!lines) fail(`no check lines in ${sel}`);
  if (links.length !== lines) fail(`${sel}: ${links.length} links for ${lines} lines`);
  for (const l of links) if (!/^https:\/\/docs\.r0\.computer\/[a-z-]+\.html#[a-z0-9-]+$/.test(l.href) || l.target !== '_blank' || !/noopener/.test(l.rel) || !/^What this means: /.test(l.label)) fail('bad link ' + JSON.stringify(l));
  return links.length;
};
await p.goto(url);
await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
await p.locator('.badge').click();
await p.getByText('Re-verify now').waitFor();
const sheet = await linksIn('.sheet ul.checks');
// U-panel: links sit under each row's folded "Details"; open the first one to show it.
await p.locator('.sheet .pc-more > summary').first().click();
await p.locator('.sheet a.doclink').first().scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/doclinks-sheet.png` });
await p.keyboard.press('Escape');
// Sending on production is a live paid request: set R0_NO_SEND=1 there.
let panel = 0;
if (!process.env.R0_NO_SEND) {
await p.locator('textarea').fill('Message for the docs link test');
await p.locator('.send').click();
await p.getByText('Show checks').first().waitFor({ timeout: 40000 });
await p.getByText('Show checks').first().click();
await p.locator('.vpanel').waitFor();
panel = await linksIn('.vpanel ul.checks');
await p.locator('.vpanel').scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/doclinks-answer.png` });
}
await p.goto(url + '#/integrity');
// the chat stays mounted (hidden) after a hash change: only the integrity page's own lists count
const shown = p.locator('ul.checks:visible');
await shown.first().waitFor({ timeout: 30000 });
await new Promise((r) => setTimeout(r, 3000));
let integrity = 0;
for (let i = 0; i < await shown.count(); i++) integrity += await shown.nth(i).locator('> li a.doclink').count();
if (integrity < 3) fail('integrity links ' + integrity);
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, sheet, panel, integrity }));
await b.close();
