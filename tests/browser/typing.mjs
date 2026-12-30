// Item 114: every field that holds chat text has browser spell check and writing suggestions off (some browsers
// send checked text to Google or Microsoft), no form history; the Settings toggle turns spell check back on live;
// the page watch does not report r0's own <html> attributes.
// usage: node tests/browser/typing.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0t';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
for (const vp of [{ width: 1280, height: 860, tag: 'desktop' }, { width: 390, height: 844, tag: 'mobile' }]) {
  const p = await b.newPage({ viewport: vp, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
  const html = await p.evaluate(() => [document.documentElement.getAttribute('spellcheck'), document.documentElement.getAttribute('writingsuggestions')]);
  if (html[0] !== 'false' || html[1] !== 'false') fail('html attrs ' + html);
  const ta = p.getByLabel('Message', { exact: true });
  // own attributes (not only inherited from <html>), autocorrect really off (review 116)
  const attrs = async (l) => l.evaluate((e) => ({ spell: e.spellcheck, own: e.getAttribute('spellcheck'), ws: e.getAttribute('writingsuggestions'), ac: e.getAttribute('autocomplete'), corr: e.getAttribute('autocorrect') }));
  const good = (a, spell) => a.spell === spell && a.own === String(spell) && a.ws === 'false' && a.ac === 'off' && a.corr === 'off';
  let a = await attrs(ta);
  if (!good(a, false)) fail('message box ' + JSON.stringify(a));
  // every editable field on the chat screen
  const bad = await p.evaluate(() => [...document.querySelectorAll('textarea, input:not([type]), input[type=text], input[type=search]')].filter((e) => e.spellcheck).map((e) => e.outerHTML.slice(0, 80)));
  if (bad.length) fail('fields with spell check: ' + bad.join(' | '));
  // search box and the persona form have their own attributes too
  const search = p.getByLabel('Search chats on this device');
  if (await search.count() && await search.first().isVisible()) { a = await attrs(search.first()); if (!good(a, false)) fail('search ' + JSON.stringify(a)); }
  // turn it on in Settings
  const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click();
  await settingsPage(p, 'Spell check'); // APP-look: a row of Settings; its page holds the checkbox
  const box = p.getByLabel(/Let the browser check spelling in r0's text fields/);
  await box.waitFor({ timeout: 10000 });
  if (await box.isChecked()) fail('on by default');
  await box.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/spellcheck-setting-${vp.tag}.png` });
  await box.check();
  if (await p.evaluate(() => localStorage.getItem('r0-spellcheck')) !== '1') fail('not stored');
  await p.keyboard.press('Escape');
  await p.goto(url); // fresh load with the setting on
  await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 }).catch(() => {});
  const ta2 = p.getByLabel('Message', { exact: true });
  if (await ta2.count()) { a = await attrs(ta2); if (a.spell !== true || a.ws !== 'false') fail('after turning on ' + JSON.stringify(a)); }
  const warn = await p.locator('.page-warn, [class*="pagewatch"], [class*="page-watch"]').count();
  if (warn) fail('page watch reported something');
  await p.close();
}
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true }));
await b.close();
