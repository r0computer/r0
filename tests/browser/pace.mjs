// Item 64 / U-speed2: answers come with the Standard pace by default; the checks panel says which; Settings,
// Hide answer timing switches to Strict or Off.
// usage: node tests/browser/pace.mjs <app url> <out dir>   (local demo stack: sends two messages)
import { showChecks } from './_look.mjs';
import { chromium } from './_browser.mjs';
import { settingsPage } from './_acct.mjs';
const [url, out] = process.argv.slice(2);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = (m) => { console.log('FAIL', m, errors); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const send = async (q) => {
  await p.locator('textarea').fill(q);
  await p.locator('.send').click();
  await p.locator('.send:not(.stop)').waitFor({ timeout: 90000 });
  await p.locator('.msg.assistant .answer-row').last().waitFor({ timeout: 30000 }); await showChecks(p); // APP-look: More > Show checks
  const r = p.locator('.vpanel .relay-seen').last();
  await r.waitFor({ timeout: 10000 });
  return r.innerText();
};
const STD = 'The answer came with padding while the model was quiet (Standard), so the relay could not see single words, pauses or when the model was thinking; it could see when the model wrote fast and when the answer ended.';
const STRICT = 'The answer came at a steady pace, with padding while the model was quiet, so the relay could not see when words were written.';
const t1 = await send('Is the answer paced?');
if (!/\(([\d,]+) of 532 bytes(, 1 of [\d,]+ bytes)*( and 1 of [\d,]+ bytes)?; [\d,]+ bytes in all\)/.test(t1)) fail('paced answer: content pieces should all be 532 bytes (plus the single head, end and nonce chunks): ' + t1);
if (!t1.includes(STD)) fail('no Standard pace sentence: ' + t1);
await p.locator('.vpanel .relay-seen').last().scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/pace-seen.png` });
const settings = async () => {
  await settingsPage(p, 'Hide their timing'); // APP-look: Settings > Hide their timing
};
await settings();
const std = p.getByLabel(/^Standard \(default\)/), strict = p.getByLabel(/^Strict:/), off = p.getByLabel(/^Off: no padding/);
await std.waitFor({ timeout: 10000 });
if (!(await std.isChecked())) fail('Standard not chosen by default');
await strict.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/pace-setting.png` });
await strict.check();
if ((await p.evaluate(() => [localStorage.getItem('r0-pace'), localStorage.getItem('r0-pace-mode')].join())) !== '1,strict') fail('Strict did not stick');
await p.keyboard.press('Escape');
const t3 = await send('Strict now?');
if (!t3.includes(STRICT) || t3.includes('(Standard)')) fail('no Strict pace sentence: ' + t3);
await settings();
await off.check();
if ((await p.evaluate(() => localStorage.getItem('r0-pace'))) !== '0') fail('turning it off did not stick');
await p.goBack().catch(() => {});
await p.goto(url);
await p.locator('textarea').waitFor({ timeout: 30000 });
const t2 = await send('And now?');
if (/steady pace|\(Standard\)/.test(t2)) fail('pace sentence while off: ' + t2);
if (!/rounded up to a size class/.test(t1) || !/rounded up to a size class/.test(t2)) fail('length class sentence missing');
// Item 72: a browser that asks to save data gets the pace off by default, and Settings says why
const p2 = await b.newPage({ viewport: { width: 390, height: 844 } });
await p2.addInitScript(() => Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true }));
await p2.goto(url);
await p2.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p2.getByText('Skip intro').count()) await p2.getByText('Skip intro').click();
await p2.getByText('Start without a lock').click();
await p2.locator('textarea').waitFor({ timeout: 30000 });
await settingsPage(p2, 'Hide their timing'); // APP-look: Settings > Hide their timing
const box2 = p2.getByLabel(/^Off: no padding/);
await box2.waitFor({ timeout: 10000 });
if (!(await box2.isChecked())) fail('save-data: pace should be off by default');
const why = p2.locator('.pace-savedata');
if ((await why.innerText()) !== 'Off by default here because your device asks to save data. Choose Standard to hide answer timing anyway.') fail('save-data note');
await why.scrollIntoViewIfNeeded();
await p2.screenshot({ path: `${out}/pace-savedata.png` });
await p2.getByLabel(/^Standard \(default\)/).check();
if (await why.count()) fail('note should go once the user chose');
if ((await p2.evaluate(() => localStorage.getItem('r0-pace'))) !== '1') fail('explicit on did not stick');
if (errors.length) fail('page errors');
console.log(JSON.stringify({ ok: true, paced: t1, strict: t3, unpaced: t2, saveData: 'off by default, explicit choice wins' }));
await b.close();
