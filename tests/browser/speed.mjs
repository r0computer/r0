// U1 (demo stack): after answers, the picker shows this device's measured speed for that model; an incognito answer
// is not counted.
// usage: node tests/browser/speed.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-speed'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
await p.goto(url);
await p.getByText(/Skip intro|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Device key only').click();
await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
const send = async (text, n) => {
  await p.locator('textarea').fill(text);
  await p.locator('.send').click();
  await p.locator('.msg.assistant').nth(n).getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  await p.locator('.send:not(.stop)').waitFor();
};
const tag = async () => {
  await p.locator('.model-btn').click(); await p.locator('.picker-list').waitFor();
  const t = p.locator('.picker-opt').first().locator('.tag.speed');
  const r = (await t.count()) ? { text: await t.innerText(), title: await t.getAttribute('title') } : undefined;
  await p.keyboard.press('Escape');
  return r;
};
if (await tag()) await fail('speed shown before any answer');
await send('hello there, tell me about verification', 0);
await send('and once more please', 1);
await p.waitForTimeout(1000);
const t2 = await tag();
if (!t2 || !/^First words in \d+(\.\d)? s/.test(t2.text) || !/last 2 answers/.test(t2.title)) await fail('after 2 answers: ' + JSON.stringify(t2));
// incognito does not count
await p.getByRole('button', { name: /Incognito/ }).click();
await send('incognito question', 0);
await p.waitForTimeout(1000);
const t3 = await tag();
if (!/last 2 answers/.test(t3?.title ?? '')) await fail('incognito answer counted: ' + JSON.stringify(t3));
await p.locator('.model-btn').click(); await p.locator('.picker-list').waitFor();
await p.screenshot({ path: `${out}/picker-speed-mobile.png`, caret: 'initial' });
await p.keyboard.press('Escape');
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, label: t2.text, title: t2.title }));
await b.close();
