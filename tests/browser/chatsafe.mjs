// E2E (demo stack): U-editswitch (an edit stays in its chat), U-incogdraft (incognito text is never stored), U-regenkeep
// (a failed new try keeps the earlier answer), U-gonemodel (a model that is no longer offered), U-cut (length limit) and
// U-pastetext (text from Word or Excel wins over the picture of it), SA-netdrop (a connection that ends or goes silent mid-answer). Usage: node tests/browser/chatsafe.mjs <appUrl> <outDir>
import { ownActions, setTool, closeTools } from './_look.mjs';
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14174/';
const out = process.argv[3] ?? '/tmp/r0-chatsafe';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
async function start(viewport = { width: 1100, height: 750 }) {
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); const errors = [];
  p.on('pageerror', (e) => errors.push(String(e))); p.on('dialog', (d) => d.accept());
  await p.goto(url); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  const box = p.locator('.composer textarea');
  const idle = async () => { await p.waitForTimeout(250); await p.locator('.send:not(.stop)').waitFor({ timeout: 40000 }); await p.waitForTimeout(250); };
  return { p, ctx, box, idle, errors,
    ask: async (t) => { await box.fill(t); await p.locator('.send').click(); await idle(); },
    users: () => p.locator('.user-text').allTextContents(),
    fresh: () => p.getByRole('button', { name: 'New chat', exact: true }).click(),
    open: async (t) => { await p.locator('.hrow .hist').filter({ hasText: t }).click(); await p.waitForTimeout(300); },
    last: () => p.locator('.msg.assistant .md').last().innerText(),
    done: async () => { assert.deepEqual(errors, []); assert.equal(await p.locator('.page-warning').count(), 0); await ctx.close(); } };
}
const tests = {
  async netDrop() { // SA-netdrop: the words that arrived stay, and one plain sentence says what happened
    const h = await start(); const { p } = h;
    await h.ask('essay test #drop');
    const cut = await p.locator('.msg.assistant').last().innerText();
    assert.match(cut, /The connection ended before the answer was complete|r0 could not be reached/, 'a plain sentence, not the raw error');
    assert.doesNotMatch(cut, /answer stream was cut off/);
    assert.ok((await h.last()).trim().length > 20, 'the words that arrived are kept');
    // A silent connection: the page's clock runs normally, then jumps 80 s once the first words are on screen.
    await p.clock.install();
    await h.box.fill('essay test #stall'); await p.locator('.send').click();
    await p.waitForFunction(() => (document.querySelectorAll('.msg.assistant .md')[1]?.textContent ?? '').trim().length > 5, null, { timeout: 30000 });
    assert.equal(await p.locator('.send.stop').count(), 1, 'still waiting before the limit');
    await p.clock.fastForward('01:20');
    await h.idle();
    const stalled = await p.locator('.msg.assistant').last().innerText();
    assert.match(stalled, /stopped sending for over a minute/);
    assert.ok((await h.last()).trim().length > 5, 'the words that arrived are kept');
    await h.done();
  },
  async edit() {
    const h = await start(); const { p } = h;
    await h.ask('chat one question'); await h.fresh(); await h.ask('chat two question');
    /* APP-look: shown on hover */ await ownActions(p); await p.getByRole('button', { name: 'Edit your last message' }).click();
    await h.open('chat one');
    assert.equal(await p.locator('.editing-chip').count(), 0); assert.equal(await h.box.inputValue(), '');
    await h.ask('a follow-up');
    assert.deepEqual(await h.users(), ['chat one question', 'a follow-up'], 'nothing in the other chat was replaced');
    await h.open('chat two'); assert.deepEqual(await h.users(), ['chat two question']);
    await h.done();
  },
  async incognitoText() {
    const h = await start(); const { p } = h;
    // APP-look: Incognito is a switch behind the plus
    await setTool(p, 'Incognito', true); await closeTools(p); await h.box.fill('INCOGNITO TEXT'); await setTool(p, 'Incognito', false); await closeTools(p);
    await p.waitForTimeout(1000); assert.equal(await h.box.inputValue(), 'INCOGNITO TEXT', 'the text stays in the box');
    await p.reload(); await p.locator('.badge').waitFor(); await p.waitForTimeout(1200);
    assert.equal(await h.box.inputValue(), '', 'but it was never stored');
    await h.box.fill('ordinary text');
    // The text is saved half a second after the last key; reload as soon as it is stored, however busy the machine is.
    const typed = Date.now();
    const stored = () => p.evaluate(async () => { for (const d of await indexedDB.databases()) { const db = await new Promise((r) => { const q = indexedDB.open(d.name); q.onsuccess = () => r(q.result); }); const has = db.objectStoreNames.contains('kv') && await new Promise((r) => { const q = db.transaction('kv').objectStore('kv').getKey('draft'); q.onsuccess = () => r(!!q.result); }); db.close(); if (has) return true; } return false; });
    while (!(await stored())) { assert.ok(Date.now() - typed < 5000, 'the text is stored within 5 s'); await p.waitForTimeout(25); }
    console.log(`draft stored after ${Date.now() - typed} ms`); await p.reload(); await p.locator('.badge').waitFor();
    const t0 = Date.now(); let back = ''; // a busy machine reads the vault later than usual; how long it took is printed
    while (!(back = await h.box.inputValue()) && Date.now() - t0 < 10_000) await p.waitForTimeout(100);
    assert.equal(back, 'ordinary text'); console.log(`draft back after ${Date.now() - t0} ms`);
    await h.done();
  },
  async keepAnswer() {
    const h = await start(); const { p } = h;
    await h.ask('keep this answer'); const before = await h.last();
    await p.route('**/api/**', (r) => r.abort());
    await p.getByRole('button', { name: 'Regenerate answer' }).click(); await p.locator('.kept-chip').waitFor({ timeout: 40000 });
    assert.equal(await h.last(), before); assert.match(await p.locator('.kept-chip').innerText(), /No new answer[\s\S]*earlier answer is kept/);
    await p.screenshot({ path: `${out}/kept.png`, caret: 'initial' });
    /* APP-look: shown on hover */ await ownActions(p); await p.getByRole('button', { name: 'Edit your last message' }).click(); await p.waitForFunction(() => document.activeElement?.matches('.composer textarea')); await p.waitForTimeout(100); /* the edit places the cursor one frame later */ await h.box.fill('edited question'); await p.locator('.send').click();
    await p.locator('.kept-chip').filter({ hasText: 'edited text is back' }).waitFor({ timeout: 40000 });
    assert.equal(await h.box.inputValue(), 'edited question'); assert.deepEqual(await h.users(), ['keep this answer']);
    await p.unroute('**/api/**'); await p.locator('.send').click(); await h.idle();
    assert.deepEqual(await h.users(), ['edited question']); assert.equal(await p.locator('.kept-chip').count(), 0);
    await p.reload(); await p.locator('.badge').waitFor(); await p.locator('.hrow .hist').first().click(); await p.locator('.user-text').waitFor();
    assert.deepEqual(await h.users(), ['edited question']);
    await h.done();
  },
  async creditsBack() { // U-refund: a message that never reached r0 costs nothing in the end
    const h = await start(); const { p } = h;
    const bal = async () => Number(/(\d+) credit/.exec(await p.locator('.drawer-foot').innerText())?.[1]);
    await h.ask('first'); const before = await bal(); assert.ok(before > 0);
    await p.route('**/api/relay', (r) => r.abort());
    await h.box.fill('never arrives'); await p.locator('.send').click(); await p.locator('.error').waitFor({ timeout: 40000 }); await h.idle();
    assert.match(await p.locator('.error').innerText(), /could not be (reached|checked just now)/);
    assert.ok(await bal() < before);
    await p.unroute('**/api/relay'); await p.waitForTimeout(15_500); await p.evaluate(() => dispatchEvent(new Event('online')));
    await p.getByText(/returned: they had not been used/).waitFor({ timeout: 20000 });
    assert.equal(await bal(), before);
    await h.done();
  },
  async stopAtOnce() { // U-stop: Stop works before the answer starts, sends nothing during the check, and costs nothing if nothing arrived
    const h = await start(); const { p } = h;
    const bal = async () => Number(/(\d+) credit/.exec(await p.locator('.drawer-foot').innerText())?.[1]);
    await h.ask('first'); const before = await bal();
    await p.route('**/api/relay', () => {}); // hangs, like a phone without signal
    await h.box.fill('hangs'); await p.locator('.send').click(); await p.locator('.send.stop').waitFor(); await p.waitForTimeout(1500);
    const t0 = Date.now(); await p.locator('.send.stop').click(); await p.locator('.send:not(.stop)').waitFor({ timeout: 5000 });
    assert.ok(Date.now() - t0 < 2500, 'Stop took ' + (Date.now() - t0) + ' ms');
    assert.match(await p.locator('.msg.assistant').last().innerText(), /Stopped before any text arrived/);
    await p.unroute('**/api/relay'); await p.waitForTimeout(16_000); await p.evaluate(() => dispatchEvent(new Event('online')));
    const until = Date.now() + 20_000; while (await bal() !== before && Date.now() < until) await p.waitForTimeout(300);
    assert.equal(await bal(), before);
    await h.ask('works again'); assert.ok((await h.last()).length > 20);
    await h.done();
  },
  async goneModel() {
    const h = await start(); const { p } = h;
    await h.ask('model test'); const old = (await p.locator('.model-btn').innerText()).split('\n')[0];
    await p.route('**/api/config', async (r) => { const x = await r.fetch(); const j = await x.json(); j.models = j.models.slice(1); await r.fulfill({ response: x, json: j }); });
    await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (/config/i.test(k)) localStorage.removeItem(k); });
    await p.reload(); await p.locator('.badge').waitFor(); await p.locator('.hrow .hist').first().click();
    const chip = p.locator('.moved-chip'); await chip.waitFor();
    const now = (await p.locator('.model-btn').innerText()).split('\n')[0];
    assert.notEqual(now, old); assert.ok((await chip.innerText()).includes(`continues with ${now}`), await chip.innerText());
    await p.screenshot({ path: `${out}/moved.png`, caret: 'initial' });
    await h.ask('again'); assert.equal(await chip.count(), 0); assert.ok((await h.last()).length > 20);
    await h.done();
  },
  async tooLong() {
    const h = await start(); const { p } = h;
    await p.locator('input[type=file]').first().setInputFiles({ name: 'long.txt', mimeType: 'text/plain', buffer: Buffer.from('word '.repeat(23_900)) });
    await p.locator('.doc-chip').waitFor(); assert.equal(await p.locator('.long-chip').count(), 0, 'fits');
    await h.box.fill('more '.repeat(1800)); await p.locator('.long-chip').waitFor();
    assert.match(await p.locator('.long-chip').innerText(), /about 32k tokens[\s\S]*reads 32k at once/);
    await h.box.fill(''); await p.locator('.doc-chip').getByRole('button', { name: 'Remove document' }).click(); await p.locator('.long-chip').waitFor({ state: 'detached' });
    await h.done();
  },
  async cutAndPaste() {
    const h = await start({ width: 390, height: 800 }); const { p } = h;
    await h.ask('#cut please'); const note = p.locator('.cut-note'); await note.waitFor();
    await p.screenshot({ path: `${out}/cut.png`, caret: 'initial' });
    await note.getByRole('button', { name: 'Continue' }).click(); await h.idle();
    assert.deepEqual(await h.users(), ['#cut please', 'Continue exactly where you stopped.']);
    if (browserName === 'chromium') {
      const paste = (withText) => p.evaluate((t) => { const d = new DataTransfer(); d.items.add(new File(['hello from a file'], 'note.txt', { type: 'text/plain' })); if (t) d.setData('text/plain', 'cells'); const el = document.querySelector('.composer textarea'); el.focus(); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); }, withText);
      await paste(true); await p.waitForTimeout(400); assert.equal(await p.locator('.doc-chip').count(), 0, 'text wins over a picture of it');
      await paste(false); await p.locator('.doc-chip').filter({ hasText: 'note.txt' }).waitFor();
    }
    await h.done();
  },
};
const r = await Promise.allSettled(Object.entries(tests).map(async ([k, f]) => { await f(); console.log('ok', k); }));
await b.close();
r.forEach((x, i) => { if (x.status === 'rejected') { console.log('FAIL', Object.keys(tests)[i], x.reason); process.exitCode = 1; } });
if (!process.exitCode) console.log(`chatsafe: all passed (${browserName})`);
