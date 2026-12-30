// Item 147: every request of a chat starts with the same random cache tag; another chat gets another tag; with the
// setting off no tag is sent. The simulated model reports what reached it ("cache test").
// usage: node tests/browser/cachesalt.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { receiptDetails } from './_acct.mjs';
import { settingsPage } from './_acct.mjs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-cachesalt'] = process.argv.slice(2);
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
const tagOf = (t) => /started with this chat's cache tag ([0-9a-f]{24})/.exec(t)?.[1];
const t1 = tagOf(await send('cache test one', 0));
const t2 = tagOf(await send('cache test two', 1));
if (!t1 || t1 !== t2) await fail(`same chat, tags ${t1} ${t2}`);
const a1 = await p.locator('.msg.assistant').nth(0).innerText();
if (/persona instructions/.test(a1)) await fail('tag counted as persona text');
// review 149: the receipt records the conversation without the tag
await p.locator('.msg.assistant .receipt-act').first().click(); // APP-look: Receipt in the answer's row
await receiptDetails(p); // APP-look: the downloads stand behind Details
const dl = p.waitForEvent('download');
await p.getByText('Download receipt with conversation').click();
const rec = (await import('node:fs')).readFileSync(await (await dl).path(), 'utf8');
const recMsgs = JSON.stringify(JSON.parse(rec).content.messages); // the demo answer itself echoes the tag on purpose
if (recMsgs.includes(t1) || /chat tag/.test(recMsgs)) await fail('receipt messages contain the tag');
if (!JSON.parse(rec).content.messages.some((m) => m.content === 'cache test one')) await fail('receipt lost the question');
await p.keyboard.press('Escape');
await p.getByText('New chat').first().click();
const t3 = tagOf(await send('cache test three', 0));
if (!t3 || t3 === t1) await fail(`new chat, tag ${t3} vs ${t1}`);
// SALT-echo: the simulated model starts its answer with the tag line ("echo tag test"); the app shows it without
let shownWhile = '';
const watch = setInterval(async () => { try { shownWhile += await p.locator('.msg.assistant').nth(1).innerText({ timeout: 50 }); } catch { /* not yet */ } }, 30);
const echoed = await send('echo tag test', 1);
clearInterval(watch);
if (/chat tag/.test(echoed) || /chat tag/.test(shownWhile)) await fail('the echoed tag line was shown: ' + echoed.slice(0, 200));
if (!/This is demo mode/.test(echoed)) await fail('answer lost: ' + echoed.slice(0, 200));
// turn it off with the checkbox in Settings, as a user would
await settingsPage(p, 'Prompt cache'); // APP-look: Settings > Prompt cache (tap on the name opens the page with the checkbox)
const box = p.getByText('Start each request with a random tag', { exact: false });
await box.waitFor({ timeout: 10000 });
await box.scrollIntoViewIfNeeded();
await p.screenshot({ path: `${out}/cache-salt-settings-desktop.png`, caret: 'initial' });
await box.click();
if ((await p.evaluate(() => localStorage.getItem('r0-cache-salt'))) !== '0') await fail('checkbox did not turn it off');
await p.keyboard.press('Escape');
const off = await send('cache test four', 2);
if (!/The request did not start with a cache tag\./.test(off)) await fail('setting off still sent a tag: ' + off.slice(-200));
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, t1, t3 }));
await b.close();
