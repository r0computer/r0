// LIVE smoke test (uses 1 real inference request): smallest model, short prompt, then the per-answer checks panel.
// Usage: node tests/browser/live-panel.mjs [url] [screenshot]. Log every run in ~/work/PROGRESS.md (max 20 live requests/day).
import { chromium } from './_browser.mjs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const shot = process.argv[3] ?? '/tmp/r0-live-panel.png';
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error' && !/429/.test(m.text())) errors.push(m.text()); });
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
// smallest model: the picker option that costs 1 credit per message (wait until it has been checked)
await p.locator('.model-btn').click();
const opt = p.locator('.picker-opt').filter({ has: p.locator('.opt-tags .tag', { hasText: /^1 credit \/ message/ }) }).filter({ has: p.locator('.hw.ok') }).first();
await opt.waitFor({ timeout: 120000 });
const small = { v: await opt.locator('.mono').innerText() };
const pickerRows = await p.locator('.picker-opt').evaluateAll((os) => os.map((o) => o.innerText.replace(/\n/g, ' | ')));
await opt.click();
await p.locator('.badge').filter({ hasText: /Verified|Partly|Not verified:/ }).waitFor({ timeout: 90000 });
const badge = await p.locator('.badge').innerText();
await p.locator('textarea').fill('Reply with one word: ok');
await p.locator('.send').click();
await p.getByRole('button', { name: /Show checks/ }).first().waitFor({ timeout: 120000 });
await p.getByRole('button', { name: /Show checks/ }).first().click();
await p.locator('.vpanel .vrows li').filter({ hasText: 'Receipt' }).filter({ hasNotText: 'Checking' }).first().waitFor({ timeout: 20000 });
const rows = await p.locator('.vpanel .vrows li').evaluateAll((ls) => ls.map((l) => ({ status: l.className, text: l.innerText.split('\n').slice(0, 2).join(': ') })));
await p.locator('.vpanel').scrollIntoViewIfNeeded();
await p.screenshot({ path: shot });
const answer = (await p.locator('.msg.assistant .md').last().innerText()).slice(0, 80);
console.log(JSON.stringify({ model: small.v, pickerRows, badge, answer, rows, errors }, null, 1));
await b.close();
if (errors.length || rows.some((r) => r.status === 'fail')) process.exit(1);
