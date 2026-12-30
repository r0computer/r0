// E2E (demo stack), U-manychats: hundreds of chats stay quick. Restores 400 made-up chats, then measures on a CPU slowed
// 4x: a key press in the message box, search while typing, and a reload. Chromium only (CDP throttling).
// Usage: node tests/browser/manychats.mjs <appUrl> <outDir> [--measure]   (--measure: numbers only, no limits)
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-manychats';
const measure = process.argv.includes('--measure');
if (browserName !== 'chromium') { console.log('skipped: needs Chromium'); process.exit(0); }
fs.mkdirSync(out, { recursive: true });
const N = 400, now = Date.now(), DAY = 86400_000;
const para = 'The report names the software that started and the chip that signed it; compare both before you trust an answer. Résumé, naïve and café stay readable. ';
const chats = Array.from({ length: N }, (_, i) => {
  const at = new Date(now - i * i * 3600_000 / 40 - 60_000).toISOString();
  return { id: i.toString(16).padStart(16, '0'), title: `Chat number ${i}`, model: 'demo/llama-sim', createdAt: at, updatedAt: at, ttl: null,
    messages: [0, 1, 2].flatMap((k) => [{ role: 'user', content: `Question ${k} of chat ${i}${i === 333 && k === 1 ? ' about a zebra crossing' : ''}`, at }, { role: 'assistant', content: para.repeat(12), at, model: 'demo/llama-sim' }]) };
});
const file = `${out}/export.json`;
fs.writeFileSync(file, JSON.stringify({ kind: 'r0-chat-export', version: 1, exportedAt: new Date(now).toISOString(), chats }));
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = [];
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
const cdp = await ctx.newCDPSession(p);
const slow = (rate) => cdp.send('Emulation.setCPUThrottlingRate', { rate });
const keys = (sel) => p.evaluate(async (sel) => {
  const ta = document.querySelector(sel); const ms = [];
  for (let i = 0; i < 15; i++) {
    const t = performance.now();
    ta.value += 'a'; ta.dispatchEvent(new InputEvent('input', { bubbles: true }));
    await new Promise((r) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }));
    ms.push(performance.now() - t);
    await new Promise((r) => setTimeout(r, 30));
  }
  ms.sort((a, b) => a - b);
  return { median: Math.round(ms[7]), worst: Math.round(ms[14]) };
}, sel);
const r = {};
await slow(4); r.keyNoChats = await keys('.composer textarea'); await p.locator('.composer textarea').fill(''); await slow(1);
await settingsPage(p, 'Back up, restore, import'); // APP-look: Settings > Back up, restore, import
await p.getByRole('button', { name: 'Restore from a backup' }).click();
await p.getByLabel('Backup file').setInputFiles(file);
const t = Date.now();
await p.getByRole('button', { name: 'Restore', exact: true }).click();
await p.getByText(new RegExp(`Restored: ${N} chats added`)).waitFor({ timeout: 60000 });
r.restore = Date.now() - t;
await p.keyboard.press('Escape');
await p.locator('.hrow').first().waitFor();
r.rowsShown = await p.locator('.hrow').count();
const heads = await p.locator('.hdate').allTextContents();
assert.deepEqual([heads[0], heads.at(-1) !== heads[0], new Set(heads).size === heads.length], ['Today', true, true], `date headings: ${heads}`);
await p.screenshot({ path: `${out}/list.png`, caret: 'initial' });
await slow(4);
r.key400Chats = await keys('.composer textarea'); await p.locator('.composer textarea').fill('');
// search: from the first letter to the right result, and the longest time the page did not react meanwhile
const s = await p.evaluate(async () => {
  const box = document.querySelector('.search input'); const set = (v) => { box.value = v; box.dispatchEvent(new InputEvent('input', { bubbles: true })); };
  let last = performance.now(), gap = 0, on = true;
  const beat = () => { const n = performance.now(); gap = Math.max(gap, n - last); last = n; if (on) setTimeout(beat, 0); }; beat();
  const run = async (word, want) => { const t = performance.now(); for (let i = 1; i <= word.length; i++) { set(word.slice(0, i)); await new Promise((r) => setTimeout(r, 150)); }
    while (![...document.querySelectorAll('.hit-title')].some((x) => x.textContent === want) || document.querySelectorAll('.hit').length !== 1) { if (performance.now() - t > 40000) return 'timeout'; await new Promise((r) => setTimeout(r, 10)); }
    return Math.round(performance.now() - t); };
  const first = await run('zebra', 'Chat number 333'); const g1 = Math.round(gap); gap = 0;
  set(''); await new Promise((r) => setTimeout(r, 200)); gap = 0;
  const second = await run('zebra', 'Chat number 333'); on = false;
  set('');
  return { first, longestFreeze: g1, second, longestFreeze2: Math.round(gap) };
});
r.search = s;
const t2 = Date.now(); await p.reload(); await p.locator('.hrow').first().waitFor({ timeout: 60000 }); r.reloadToList = Date.now() - t2;
await slow(1);
await b.close(); fs.unlinkSync(file);
console.log(JSON.stringify(r));
assert.deepEqual(errors, []);
if (!measure) {
  assert.ok(r.key400Chats.median < 60, `a key press with ${N} chats takes ${r.key400Chats.median} ms`);
  assert.ok(typeof s.first === 'number' && s.longestFreeze < 300 && s.longestFreeze2 < 300, `search froze the page: ${JSON.stringify(s)}`);
}
console.log('ok');
