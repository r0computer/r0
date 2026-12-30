// U-speed: what a phone user waits for, on production, with operator credits (never the public free tier).
//   node dist/tools/operator-credits.mjs --credits N "U-speed browser"      (writes /tmp/r0-op)
//   node tests/browser/prod-speed.mjs https://app.r0.computer/ <out.json> --restore /tmp/r0-op [--model text]
//        [--runs 5] [--pace on|off] [--quick on|off] [--net none|4g|slow] [--cpu 4] [--prompt hi]
// Phone-size page (390x844). In Chromium --cpu and --net throttle through CDP (4g: 70 ms, 9 Mbit/s down, 3 up;
// slow: 150 ms, 1.6 Mbit/s down, 0.75 up); in WebKit (R0_BROWSER=webkit R0_DEVICE=iphone) neither is available.
// Measures: the first hardware check after opening the app (with the check's own steps from the opt-in trace), then
// per message: tap Send -> "Thinking" shown -> first answer word -> answer complete (Copy answer).
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const restore = opt('restore'), modelWanted = opt('model'), runs = Number(opt('runs', 5)), pace = opt('pace', 'on'), quick = opt('quick', 'off');
const net = opt('net', 'none'), cpu = Number(opt('cpu', 1)), prompt = opt('prompt', 'hi');
// --stale N: before the last message, wait N minutes (a tap every minute, as a person reading would), so the check
// from the first message has run out; shows whether that message waits for a new check (U-speed).
const stale = Number(opt('stale', 0));
const [url, out] = args;
if (!url || !out || !restore) { console.error('usage: prod-speed.mjs <app url> <out.json> --restore DIR [--model text] [--runs N] [--pace on|off] [--net none|4g|slow] [--cpu N]'); process.exit(2); }

const b = await chromium.launch();
const ctx = await b.newContext(process.env.R0_DEVICE ? {} : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const p = await ctx.newPage();
p.setDefaultTimeout(15000);
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
let freeClaims = 0;
await p.route('**/api/credits/free', (r) => { freeClaims++; return r.abort(); });
await p.addInitScript(([pace, quick]) => {
  globalThis.__r0trace = [];
  localStorage.setItem('r0-pace', pace === 'on' ? '1' : '0');
  if (quick === 'on') localStorage.setItem('r0-quick', '1'); else localStorage.removeItem('r0-quick');
}, [pace, quick]);
let bytesIn = 0;
if (browserName === 'chromium') {
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Network.enable');
  cdp.on('Network.dataReceived', (e) => { bytesIn += e.encodedDataLength || e.dataLength; });
  const prof = { '4g': { latency: 70, downloadThroughput: 9e6 / 8, uploadThroughput: 3e6 / 8 }, slow: { latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 } }[net];
  if (prof) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...prof });
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
}
const fail = async (what, e) => { console.log('FAILED:', what, errors.slice(0, 5), (await p.locator('body').innerText().catch(() => '')).slice(0, 800)); await b.close(); process.exit(1); };
const settled = () => p.waitForFunction(() => { const t = document.querySelector('.badge')?.textContent ?? ''; return /Verified|Partly|Blocked|Not verified/.test(t) && !/Checking|Verifying/.test(t); }, null, { timeout: 180000 });
const result = { browser: browserName, device: process.env.R0_DEVICE || '390x844', net, cpu, pace, quick, prompt, model: modelWanted ?? 'default', runs: [] };

// 1. First open: intro, device key, the start model's check.
await p.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' });
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 60000 });
if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
const tOpen = Date.now();
await p.getByText(/Start without a lock|Device key only/).first().click();
await settled().catch((e) => fail('first check', e));
result.firstCheckMs = Date.now() - tOpen;
result.firstCheckTrace = await p.evaluate(() => globalThis.__r0trace.slice(0, 40));

// 2. Operator credits (Settings > Restore), back to the chat; pick the model.
const drawer = async () => { const m = p.getByLabel('Menu', { exact: true }); if (await m.isVisible() && !(await p.locator('.drawer.open').count())) await m.click(); };
await drawer(); await acctItem(p, 'Settings');
await p.getByRole('button', { name: 'Restore from a backup' }).click();
await p.getByLabel('Backup file').setInputFiles(`${restore}/credits.r0backup.json`);
await p.locator('#bk-open').fill(fs.readFileSync(`${restore}/pass`, 'utf8').trim());
await p.getByRole('button', { name: 'Restore', exact: true }).click();
await p.getByText(/Restored: .*\d+ credits/).waitFor({ timeout: 120000 }).catch((e) => fail('restore', e));
await p.keyboard.press('Escape');
// the app may reload itself after a restore: a navigation cut by that reload is tried again
for (let k = 0; ; k++) { try { await p.waitForTimeout(1000); await p.goto(url, { timeout: 120000, waitUntil: 'domcontentloaded' }); break; } catch (e) { if (k >= 3 || !/ERR_ABORTED|interrupted/.test(String(e))) throw e; } }
await settled().catch((e) => fail('check after restore', e));
if (modelWanted) {
  await p.locator('button.model, .model-btn, [aria-label^="Model"]').first().click();
  const o = p.locator('.picker-opt').filter({ hasText: modelWanted });
  if (await o.count() < 1) await fail(`--model ${modelWanted}: no option`);
  const tPick = Date.now();
  await o.first().click();
  await settled().catch((e) => fail('check of the picked model', e));
  result.pickCheckMs = Date.now() - tPick;
}
result.modelShown = (await p.locator('button.model, .model-btn, [aria-label^="Model"]').first().innerText()).replace(/\s+/g, ' ').trim();

// 3. Messages: a fresh chat each time (same model), "hi", timed from the tap.
for (let i = 0; i < runs; i++) {
  if (i) { await p.keyboard.press('Escape').catch(() => {}); await drawer(); await p.getByRole('button', { name: 'New chat' }).first().click().catch(() => {}); await p.keyboard.press('Escape').catch(() => {}); }
  if (stale && i === runs - 1) {
    for (let k = 0; k < stale; k++) { await p.waitForTimeout(60_000); await p.mouse.click(5, 300); }
    result.staleMin = stale;
  }
  await p.locator('textarea').fill(prompt);
  const before = bytesIn;
  await p.evaluate(() => {
    const t0 = performance.now(), m = (globalThis.__r0m = { t0 });
    const n0 = document.querySelectorAll('.msg.assistant').length;
    const look = () => {
      const all = document.querySelectorAll('.msg.assistant'); if (all.length <= n0) return;
      const a = all[all.length - 1], t = performance.now() - t0;
      if (m.shown === undefined) m.shown = t;
      if (m.waiting === undefined && /Waiting for the model/.test(a.textContent)) m.waiting = t;
      if (m.thinking === undefined && a.querySelector('.reasoning')) m.thinking = t;
      if (m.answer === undefined && [...a.querySelectorAll('p, li, pre, h3, h4, td')].some((e) => !e.closest('.reasoning') && !e.classList.contains('small') && e.textContent.trim())) m.answer = t;
      if (m.done === undefined && (a.querySelector('[aria-label="Copy answer"]') || a.querySelector('.error'))) m.done = t;
    };
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await p.locator('.send').click();
  const r = await p.waitForFunction(() => globalThis.__r0m.done !== undefined && globalThis.__r0m, null, { timeout: 180000, polling: 100 }).then((h) => h.jsonValue()).catch(() => undefined);
  const err = await p.locator('.msg.assistant').last().locator('.error, [role="alert"]').innerText().catch(() => '');
  const words = (await p.locator('.msg.assistant').last().innerText().catch(() => '')).trim().split(/\s+/).length;
  const row = r ? { waitingMs: Math.round(r.waiting ?? NaN), thinkingMs: Math.round(r.thinking ?? NaN), answerMs: Math.round(r.answer ?? NaN), doneMs: Math.round(r.done), kbIn: Math.round((bytesIn - before) / 1024), words } : { failed: true, err: err.slice(0, 120) };
  console.log(JSON.stringify(row)); result.runs.push(row);
}
result.freeClaimsBlocked = freeClaims;
result.errors = errors.filter((e) => !/Failed to load|credits\/free/.test(e)).slice(0, 5);
fs.writeFileSync(out, JSON.stringify(result, null, 1));
console.log(JSON.stringify({ firstCheckMs: result.firstCheckMs, pickCheckMs: result.pickCheckMs, model: result.modelShown }));
await b.close();
