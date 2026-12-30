// SA-upgrade (found by the upgrade check): a message sent right after a tap on another chat in the list went into
// the chat the user had just left (the tapped one was still being read and decrypted), and two quick taps could end
// on the first one. Now: sending waits until the tapped chat is shown, and the last tap wins.
// Usage: node tests/browser/chatswitch.mjs <appUrl>   (demo stack)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
const r = { kept: 0 };
const NAMES = ['alpha topic', 'beta topic', 'gamma topic'];
const done = async () => { await p.getByRole('button', { name: 'Copy answer' }).last().waitFor({ timeout: 30000 }); await p.locator('.send:not(.stop)').waitFor({ timeout: 30000 }); };
for (const w of NAMES) { await p.keyboard.press('Control+Shift+O'); await p.locator('textarea').fill(`first: ${w}`); await p.keyboard.press('Enter'); await done(); }
const item = (w) => p.locator('.history .hist').filter({ hasText: w }).first();
const shown = async () => (await p.locator('main').first().innerText());
const holds = async (w, s) => { await item(w).click(); await p.locator("main").getByText(`first: ${w}`).first().waitFor(); return (await shown()).includes(s); };
// 1. tap another chat and send at once (gamma is shown now)
for (let round = 0; round < 3; round++) {
  const msg = `SWITCHED ${round}`;
  const from = NAMES[(round + 2) % 3], to = NAMES[round % 3];
  if (!(await shown()).includes(`first: ${from}`)) await holds(from, '');
  await item(to).click();
  await p.locator('textarea').fill(msg); await p.keyboard.press('Enter');
  // an Enter while the tapped chat is still being opened sends nothing and keeps the text; the next one sends it
  await p.locator('.send:not(.stop)').waitFor(); await p.waitForTimeout(300);
  if (await p.locator('textarea').inputValue() === msg) { r.kept++; await p.keyboard.press('Enter'); }
  await p.locator('main').getByText(msg).first().waitFor({ timeout: 10000 }).catch(() => assert.fail(`round ${round}: the message did not show in the tapped chat (sent into the chat left behind?)`));
  await done(); await p.waitForTimeout(500);
  assert.ok((await shown()).includes(`first: ${to}`), `round ${round}: the tapped chat is shown`);
  assert.equal(await holds(to, msg), true, `round ${round}: message is in the tapped chat`);
  assert.equal(await holds(from, msg), false, `round ${round}: message is not in the chat left behind`);
  await item(to).click(); await p.locator("main").getByText(`first: ${to}`).first().waitFor();
}
// 2. two quick taps: the last one wins
for (let i = 0; i < 5; i++) {
  const [a, z] = i % 2 ? [NAMES[0], NAMES[1]] : [NAMES[1], NAMES[2]];
  await item(a).click(); await item(z).click();
  await p.waitForTimeout(800);
  const t = await shown();
  assert.ok(t.includes(`first: ${z}`) && !t.includes(`first: ${a}`), `quick taps ${i}: the last tapped chat is shown`);
}
assert.deepEqual(errors, []);
await b.close();
console.log('chatswitch: ok', JSON.stringify(r));
