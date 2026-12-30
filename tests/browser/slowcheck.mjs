// P3 (demo stack): on a slow link the picker shows what is already known while this browser checks: "Verified N min
// ago · checking again" for a model this device verified before. Such a model can be picked mid-check; its message
// waits for this browser's own check. Relay requests are delayed to mimic a slow phone.
// usage: node tests/browser/slowcheck.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-slowcheck'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
const r = {};
// Seed: this device verified both models 5 minutes ago (as a real, non-demo check would have recorded).
await p.addInitScript(() => {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  localStorage.setItem('r0-last-checks', JSON.stringify({ 'demo/llama-sim': { state: 'verified', at, summary: 'ok', provider: 'r0-demo' }, 'demo/qwen-sim': { state: 'verified', at, summary: 'ok', provider: 'r0-demo' } }));
});
// Slow phone: every relay request (POST) takes 2.5 s longer.
let slow = true;
await p.route('**/*', async (route) => { if (slow && route.request().method() === 'POST') await new Promise((ok) => setTimeout(ok, 2500)); route.continue().catch(() => {}); });
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.model-btn').waitFor({ timeout: 30000 });
await p.waitForTimeout(500);
const badge = await p.locator('.badge').first().innerText();
r.topBadge = badge;
if (!/Verified · rechecking|Verifying enclave|Rechecking…|Checking…/.test(badge)) await fail('top badge while checking: ' + badge);
await p.locator('.model-btn').click();
await p.locator('.picker-list').waitFor();
const opt2 = p.locator('.picker-opt', { hasText: 'Demo model 2' });
// APP-look: the row's chip is now a dot button (.hw-btn) with the chip's words as hidden text and its reason as the title
const label = (await opt2.locator('.hw-btn .sr-only').textContent()).trim();
const why = await opt2.locator('.hw-btn').getAttribute('title');
r.pickerLabel = label + ' / ' + why;
if (label !== 'Checking…' || !/Verified on this device 5 min ago, checking again/.test(why ?? '')) await fail('picker label while checking: ' + r.pickerLabel);
if (!/Verified on this device 5 min ago/.test(await opt2.getAttribute('aria-label') ?? '')) await fail('spoken label lacks the earlier check');
await p.locator('.picker-foot summary').click(); // U-find: the long text is folded
const foot = await p.locator('.picker-foot').innerText();
if (!/still checking some of them/.test(foot)) await fail('foot: ' + foot);
await p.screenshot({ path: `${out}/picker-checking-mobile.png`, caret: 'initial' });
if ((await opt2.locator('.opt-name').getAttribute('aria-disabled')) !== 'false') await fail('a model verified before cannot be picked while checking');
await opt2.click();
if (!/Demo model 2/.test(await p.locator('.model-btn').innerText())) await fail('pick did not switch');
r.pickedWhileChecking = true;
// Its message waits for the browser's own check (demo result), then is answered.
slow = false;
await p.locator('textarea').fill('hello');
await p.locator('.send').click();
await p.locator('.msg.assistant').first().getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 60000 });
const vs = await p.locator('.msg.assistant').first().innerText();
if (!/demo mode/i.test(vs)) await fail('answer: ' + vs.slice(0, 200));
// After checking, the browser's result (demo) replaces the remembered label; demo is not remembered as hardware.
await p.locator('.model-btn').click();
await p.locator('.picker-list').waitFor();
await p.waitForFunction(() => !document.querySelector('.picker-opt .hw-btn .mdot.prev'), null, { timeout: 60000 }); // APP-look: the dot
r.afterCheck = await p.locator('.picker-opt .hw-btn .sr-only').allTextContents();
if (!r.afterCheck.every((t) => /Demo/.test(t))) await fail('after check: ' + r.afterCheck);
await p.keyboard.press('Escape');
if ((await p.locator('body').innerText()).includes('most likely a browser')) await fail('page watch false alarm');
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, ...r }));
await b.close();
