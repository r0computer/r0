// NIGHT-51a: a phone user who leaves r0 (another app, the lock screen) while an answer comes in. A phone may throw the
// page away in the background and load it again on return. Fails on the two faults found on 2026-12-29:
// (1) the part of the answer that had arrived was gone after that reload ("This message has no saved answer"); now it
// is stored when the page is hidden, with a note and Continue, and a finished answer replaces it; a new try keeps the
// earlier answer (fails on the old build); (2) the stored draft was removed at Send before the question was stored, so
// a page reloaded in that same moment kept neither (seen only with an instant reload; this part is a guard).
// usage: node tests/browser/leaveapp.mjs <app url>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const [url = 'http://127.0.0.1:14173/'] = process.argv.slice(2);
const NOTE = 'r0 was closed or reloaded before this answer was complete';
const b = await chromium.launch();
const errors = [];
async function fresh() {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browserName === 'chromium', extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  // the page's visibility as a phone reports it when the user switches apps
  await ctx.addInitScript(() => { let vis = 'visible'; Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => vis }); Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => vis === 'hidden' }); window.__setVis = (v) => { vis = v; document.dispatchEvent(new Event('visibilitychange')); }; });
  const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).first().waitFor({ timeout: 30000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 60000 });
  return p;
}
const lastAnswer = (p) => p.evaluate(() => [...document.querySelectorAll('.msg.assistant')].at(-1)?.innerText ?? '');
const ask = async (p, t) => { await p.locator('.composer textarea').fill(t); await p.locator('.send').tap(); await p.locator('.send.stop').waitFor(); };
const someText = (p) => p.waitForFunction(() => ([...document.querySelectorAll('.msg.assistant .md')].at(-1)?.textContent.length ?? 0) > 20, null, { timeout: 30000 });
const done = (p) => p.locator('.send.stop').waitFor({ state: 'detached', timeout: 30000 });
const away = async (p) => { await p.evaluate(() => window.__setVis('hidden')); await p.waitForTimeout(400); };
const reload = async (p) => { await p.reload(); await p.locator('.msg.assistant, .no-reply').first().waitFor({ timeout: 30000 }); await p.waitForTimeout(500); };
try {
  { // (1) left during the answer, page thrown away: the part is there with the note, and Continue finishes it
    const p = await fresh();
    await ask(p, 'Explain how a TEE protects a prompt'); await someText(p); await away(p); await reload(p);
    const t = await lastAnswer(p);
    assert.ok(t.includes('This is demo mode') && t.includes(NOTE) && t.includes('The part above is kept'), `part kept after reload: ${t.slice(0, 300)}`);
    assert.equal(await p.locator('.no-reply').count(), 0, 'no "no saved answer" note');
    await p.getByRole('button', { name: 'Continue', exact: true }).last().tap(); await p.locator('.send.stop').waitFor(); await done(p);
    assert.ok(!(await lastAnswer(p)).includes(NOTE), 'Continue answered');
    await p.context().close();
  }
  { // left and came back before the answer ended: the finished answer replaces the part (no note after a reload)
    const p = await fresh();
    await ask(p, 'Explain how a TEE protects a prompt'); await someText(p); await away(p);
    await p.evaluate(() => window.__setVis('visible')); await done(p); await p.waitForTimeout(800); await reload(p);
    const t = await lastAnswer(p);
    assert.ok(t.includes('simulated enclave runs on the r0 server') && !t.includes(NOTE), `finished answer stored: ${t.slice(-300)}`);
    await p.context().close();
  }
  { // a new try left midway keeps the earlier answer
    const p = await fresh();
    await ask(p, 'First question'); await done(p);
    await p.getByRole('button', { name: /Regenerate/ }).last().tap(); await p.locator('.send.stop').waitFor(); await someText(p); await away(p); await reload(p);
    const t = await lastAnswer(p);
    assert.ok(t.includes('simulated enclave runs on the r0 server') && !t.includes(NOTE), `earlier answer kept: ${t.slice(-300)}`);
    await p.context().close();
  }
  { // (2) Send, then at once to another app, and the phone throws the page away: the question is stored or back in the box
    const p = await fresh();
    for (let i = 0; i < 10; i++) {
      await p.getByRole('button', { name: /New chat/ }).first().tap().catch(() => {});
      const q = `Question number ${i}`;
      await p.locator('.composer textarea').fill(q); await p.waitForTimeout(900); // the typed draft is kept after 0.5 s
      await p.locator('.send').tap(); await p.evaluate(() => window.__setVis('hidden')); await p.waitForTimeout(i * 15); await p.reload();
      await p.locator('.composer textarea').waitFor({ timeout: 30000 }); await p.waitForTimeout(1500);
      const kept = await p.evaluate((q) => document.querySelector('.composer textarea').value === q || [...document.querySelectorAll('.user-text')].some((x) => x.textContent.includes(q)) || [...document.querySelectorAll('aside li, .chat-list li, nav li')].some((x) => x.textContent.includes(q)), q);
      if (!kept) { await p.getByRole('button', { name: 'Menu', exact: true }).tap().catch(() => {}); await p.waitForTimeout(400); }
      const inList = kept || await p.getByText(q).count() > 0;
      assert.ok(inList, `question ${i} lost after a reload right after Send`);
      await p.locator('.composer textarea').fill(''); await p.waitForTimeout(700);
      if (await p.getByRole('button', { name: 'Close menu' }).count()) await p.getByRole('button', { name: 'Close menu' }).tap();
    }
    await p.context().close();
  }
  assert.deepEqual(errors, [], 'page errors');
  console.log(`leaveapp ok (${browserName})`);
} catch (e) { console.error(`leaveapp FAIL (${browserName}):`, e.message); process.exitCode = 1; }
await b.close();
