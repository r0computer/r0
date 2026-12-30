// U-identity-c: each request tells the model its own name in one line (after the date), which is not counted as
// persona text; Settings > Model name turns it off. The simulated model reports what reached it ("name test").
// usage: node tests/browser/namehint.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { settingsPage } from './_acct.mjs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-namehint'] = process.argv.slice(2);
(await import('node:fs')).mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const send = async (text, n) => {
  await p.locator('textarea').fill(text);
  await p.locator('.send').click();
  const m = p.locator('.msg.assistant').nth(n);
  await m.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  await p.locator('.send:not(.stop)').waitFor();
  return m.innerText();
};
const on = await send('name test', 0);
const named = /The request named the model: (Your model name is [^\n]+)/.exec(on)?.[1];
if (!named || !/\. If asked which model you are, say /.test(named)) await fail('no name line: ' + on.slice(-300));
if (/persona instructions/.test(on)) await fail('name line counted as persona text');
await settingsPage(p, 'Model name'); // APP-look: Settings > Model name (its page has today's box)
const box = p.getByText('Tell the model its own name', { exact: false });
await box.waitFor({ timeout: 10000 });
await box.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/name-hint-settings-desktop.png`, caret: 'initial' });
await box.click();
if ((await p.evaluate(() => localStorage.getItem('r0-identity-hint'))) !== '0') await fail('checkbox did not turn it off');
await p.keyboard.press('Escape');
const off = await send('name test again', 1);
if (!/The request did not name the model\./.test(off)) await fail('setting off still named the model: ' + off.slice(-200));
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, named }));
await b.close();
