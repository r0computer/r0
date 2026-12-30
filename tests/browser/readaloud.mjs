// P6h (demo stack with the simulated second provider: R0_DEMO_SECOND_PROVIDER=1): an answer has "Read aloud · N cr";
// a click reads it part by part (the simulator answers each sealed part with a tone), the button turns into Stop while
// reading and back when done; the credits match the plan; Stop ends a reading early.
// usage: node tests/browser/readaloud.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { answerMore } from './_look.mjs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-readaloud'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const r = {};
for (const [tag, viewport] of [['desktop', { width: 1280, height: 860 }], ['mobile', { width: 390, height: 844 }]]) {
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|media/i.test(m.text())) errors.push(m.text()); });
  const fail = async (m) => { console.log('FAIL', tag, m, errors); await p.screenshot({ path: `${out}/${tag}-fail.png`, caret: 'initial' }).catch(() => {}); await b.close(); process.exit(1); };
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
  await p.waitForFunction(() => Number(document.querySelector('.acct-row')?.getAttribute('data-credits')?.match(/\d+/)?.[0] ?? 0) > 0, null, { timeout: 30000 }).catch(() => fail('no free credits'));
  const credits = async () => Number((await p.locator('.acct-row').getAttribute('data-credits')).match(/\d+/)[0]);
  await p.locator('textarea').fill('Show formatting, a link test and a long answer');
  await p.keyboard.press('Enter');
  await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
  // APP-look: Read aloud is in the answer's More menu (its item carries the cost); the button shows only while reading (Stop)
  const readItem = async () => { const m = await answerMore(p, p.locator('.msg.assistant').last()); return m.getByRole('menuitem', { name: /Read this answer aloud/ }); };
  const btn = { click: async () => (await readItem()).click() };
  const item = await readItem();
  await item.waitFor({ timeout: 30000 }).catch(() => fail('no Read aloud button'));
  const label = await item.innerText();
  await p.keyboard.press('Escape');
  const m = /Read this answer aloud \((\d+) credits?\)/.exec(label);
  if (!m) await fail('label: ' + label);
  const cost = Number(m[1]);
  const c0 = await credits();
  await btn.click();
  await p.locator('.msg.assistant .read-aloud.on').waitFor({ timeout: 10000 }).catch(() => fail('no Stop state'));
  await p.screenshot({ path: `${out}/${tag}-reading.png`, caret: 'initial' });
  await p.locator('.msg.assistant .read-aloud:not(.on)').last().waitFor({ state: 'attached', timeout: 90000 }).catch(() => fail('reading did not finish'));
  await p.waitForTimeout(500);
  const canPlay = await p.evaluate(async () => { const a = new Audio('data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA=='); try { await a.play(); return true; } catch { return false; } });
  if (!canPlay) { // Playwright's Linux WebKit has no audio output: the app must say so plainly, and not charge for more than it fetched
    const notes = (await p.locator('.note, .notice, [role=status], [role=alert]').allInnerTexts()).join(' | ');
    if (!/This browser could not play the audio/.test(notes)) await fail('no plain playback error: ' + notes);
    if (c0 - await credits() > 2) await fail('charged more than the fetched parts');
    r[tag] = 'no audio output in this browser: plain error shown';
    await ctx.close(); continue;
  }
  const spent = c0 - await credits();
  if (spent !== cost) await fail(`spent ${spent}, planned ${cost}; notes: ${(await p.locator('.note, .notice, [role=status], [role=alert]').allInnerTexts()).join(' | ').slice(0, 300)}`);
  if (errors.length) await fail('page errors');
  // Stop early: at most the parts already asked for are paid
  if (cost > 1) {
    const c1 = await credits();
    await btn.click();
    await p.locator('.msg.assistant .read-aloud.on').waitFor({ timeout: 10000 });
    await p.locator('.msg.assistant .read-aloud.on').click();
    await p.waitForTimeout(1500);
    if (await p.locator('.msg.assistant .read-aloud.on').count()) await fail('Stop did not stop');
    const s2 = c1 - await credits();
    if (s2 > 2) await fail('stopped reading spent ' + s2);
    r[tag + 'Stop'] = s2;
  }
  r[tag] = { cost };
  await ctx.close();
}
console.log(JSON.stringify({ ok: true, ...r }));
await b.close();
