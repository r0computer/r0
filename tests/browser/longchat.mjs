// E2E (demo stack), U-longchat: a long chat stays quick. Builds a chat of long answers, then measures on a slowed CPU how
// long a key press takes to show and how much work an answer in progress costs. Chromium only (CDP throttling).
// Usage: node tests/browser/longchat.mjs <appUrl> <outDir> [answers=4] [--measure]   (--measure: numbers only, no limits)
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-longchat';
const answers = Number(process.argv[4] ?? 4) || 4;
const measure = process.argv.includes('--measure');
if (browserName !== 'chromium') { console.log('skipped: needs Chromium'); process.exit(0); }
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
const box = p.locator('.composer textarea');
const cdp = await ctx.newCDPSession(p);
await cdp.send('Performance.enable');
const busy = async () => { const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value])); return { task: m.TaskDuration, script: m.ScriptDuration, layout: m.LayoutDuration + m.RecalcStyleDuration, at: m.Timestamp }; };
const idle = () => p.locator('.send:not(.stop)').waitFor({ timeout: 180000 });
const ask = async (t) => { await box.fill(t); await p.locator('.send').click(); await p.locator('.send.stop').waitFor(); };
// time from key press to the next painted frame, in the page
const keys = () => p.evaluate(async () => {
  const ta = document.querySelector('.composer textarea'); const ms = [];
  for (let i = 0; i < 15; i++) {
    const t = performance.now();
    ta.value += 'a'; ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
    await new Promise((r) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }));
    ms.push(performance.now() - t);
    await new Promise((r) => setTimeout(r, 30));
  }
  ms.sort((a, b) => a - b);
  return { median: Math.round(ms[7]), worst: Math.round(ms[14]) };
});
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
const short = await keys(); await box.fill('');
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
for (let i = 0; i < answers; i++) { await ask(`essay test ${i + 1}`); await idle(); }
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
const long = await keys(); await box.fill('');
await ask('essay test, the last one');
await p.waitForFunction((n) => (document.querySelectorAll('.msg.assistant')[n]?.textContent.length ?? 0) > 300, answers, { timeout: 60000 });
const a = await busy(); const t0 = Date.now();
const during = await keys(); // typing the next question while the answer is written
await p.waitForTimeout(1500);
const z = await busy();
const wall = z.at - a.at;
await idle();
const finished = (Date.now() - t0) / 1000;
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
const text = await p.locator('.msg.assistant .md').last().innerText();
const r = { answers, keyEmptyChat: short, keyLongChat: long, keyWhileAnswering: during, answering: { busyPct: Math.round(100 * (z.task - a.task) / wall), scriptPct: Math.round(100 * (z.script - a.script) / wall), layoutPct: Math.round(100 * (z.layout - a.layout) / wall) }, answerDoneAfter: Math.round(finished * 10) / 10 };
await p.screenshot({ path: `${out}/longchat.png`, caret: 'initial' });
await b.close();
console.log(JSON.stringify(r));
assert.match(text, /Part 5/i, 'the whole answer is shown');
assert.deepEqual(errors, []);
if (!measure) {
  // generous limits: they catch a return of "every key press draws the whole chat again", not small changes
  assert.ok(long.median < 60, `a key press in a long chat takes ${long.median} ms`);
  assert.ok(during.worst < 700, `a key press during an answer took ${during.worst} ms`);
}
console.log('ok');
