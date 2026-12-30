// SA-atrest (demo stack): what r0 leaves on the device, checked over ALL browser storage, not only r0's own keys.
// 1. A saved chat with a marker word in the question, a document, an image name, a folder name, the search box and an
//    unsent draft: the word is in no storage in plain text (every localStorage/sessionStorage value, every record of
//    every IndexedDB database, Cache API bodies, cookies).
// 2. An incognito chat that uses a document, Regenerate, Edit, an image and Compare changes no stored record except
//    the credit wallet (spent tokens), and writes no key of any other kind.
// 3. Panic wipe leaves nothing, whatever the name: no keys, databases, caches, cookies, OPFS files, service workers,
//    storage estimate 0 (Chromium). OPFS must be empty too: panic deletes the vault's shred file (SA-wipedisk).
// Usage: node tests/browser/atrest.mjs <appUrl> <outDir>
import { setTool, ownActions, tool } from './_look.mjs';
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-atrest';
fs.mkdirSync(out, { recursive: true });
const MARK = 'MARKQ7ZV';
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const b = await chromium.launch();
const errors = [];
const r = {};

/** Every stored value, hashed, with a flag when it holds MARK in plain text (also as UTF-16 or base64 of MARK). */
const snapshot = (p) => p.evaluate(async (mark) => {
  const forms = [mark, btoa(mark).slice(0, 8), Array.from(mark).join('\u0000')];
  const hit = (s) => forms.some((f) => s.includes(f));
  const h = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join('');
  const text = (v) => { try { return JSON.stringify(v, (_k, x) => (x instanceof ArrayBuffer || ArrayBuffer.isView(x)) ? new TextDecoder('latin1').decode(x instanceof ArrayBuffer ? x : new Uint8Array(x.buffer, x.byteOffset, x.byteLength)) : x) ?? String(v); } catch { return String(v); } };
  const out = { rec: {}, marks: [] };
  const put = async (k, s) => { out.rec[k] = await h(s); if (hit(s)) out.marks.push(k); };
  for (const d of (await indexedDB.databases?.()) ?? []) {
    const db = await new Promise((res, rej) => { const o = indexedDB.open(d.name); o.onsuccess = () => res(o.result); o.onerror = () => rej(o.error); });
    for (const st of Array.from(db.objectStoreNames)) {
      const [ks, vs] = await new Promise((res) => { const s = db.transaction(st).objectStore(st); const a = s.getAllKeys(); const v = s.getAll(); v.onsuccess = () => res([a.result, v.result]); });
      for (let i = 0; i < ks.length; i++) await put(`idb:${d.name}/${st}/${ks[i]}`, text(vs[i]));
    }
    db.close();
  }
  for (const [n, s] of [['local', localStorage], ['session', sessionStorage]]) for (const k of Object.keys(s)) await put(`${n}:${k}`, k + '=' + s.getItem(k));
  for (const c of await caches.keys()) { const cc = await caches.open(c); for (const q of await cc.keys()) await put(`cache:${c}:${q.url}`, q.url + new TextDecoder('latin1').decode(await (await cc.match(q)).arrayBuffer())); }
  if (document.cookie) await put('cookie', document.cookie);
  return out;
}, MARK);

/** Everything the browser holds for this origin, by name. */
const inventory = (p) => p.evaluate(async () => {
  let opfs = [];
  try { const d = await navigator.storage.getDirectory(); for await (const [n] of d.entries()) opfs.push(n); } catch { opfs = []; /* no OPFS here */ }
  return {
    local: Object.keys(localStorage), session: Object.keys(sessionStorage), dbs: ((await indexedDB.databases?.()) ?? []).map((d) => d.name),
    caches: await caches.keys(), cookie: document.cookie, opfs, sw: (await navigator.serviceWorker?.getRegistrations?.() ?? []).length,
    usage: await navigator.storage?.estimate?.().then((e) => e.usage, () => undefined),
  };
});

async function open(label) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(`${label}: ${e}`));
  p.on('dialog', (d) => d.accept());
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free')), null, { timeout: 30000 });
  return p;
}
const idle = (p) => p.locator('.send:not(.stop)').waitFor({ timeout: 40000 });
async function send(p, t) {
  const n = await p.getByRole('button', { name: 'Copy answer' }).count();
  await p.locator('textarea').fill(t);
  await p.keyboard.press('Control+Enter'); // on a phone Return is a new line
  await p.waitForFunction((n) => document.querySelectorAll('button[aria-label="Copy answer"]').length > n, n, { timeout: 40000 });
  await idle(p);
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
async function useImageModel(p) {
  await p.locator('.model-btn').click();
  await p.locator('.picker-opt', { hasText: 'Demo model 2' }).click();
}
const attachDoc = async (p) => { await p.locator('input[type=file]').first().setInputFiles({ name: `${MARK}-notes.txt`, mimeType: 'text/plain', buffer: Buffer.from(`doc body ${MARK} doc`) }); await p.getByText(`${MARK}-notes.txt`).first().waitFor(); };
const attachImage = async (p) => { await p.locator('input[type=file]').first().setInputFiles({ name: `${MARK}.png`, mimeType: 'image/png', buffer: PNG }); await p.locator('.img-chip').waitFor(); };

// --- 1. saved chat: the marker reaches the vault only encrypted ---
{
  const p = await open('saved');
  await send(p, `plain question ${MARK} here`);
  await attachDoc(p); await send(p, 'summarise the document');
  await useImageModel(p); await attachImage(p); await send(p, 'what is in the picture');
  await p.getByRole('button', { name: 'New folder' }).click();
  await p.getByLabel('New folder name').fill(`${MARK} folder`); await p.keyboard.press('Enter');
  await p.getByRole('button', { name: `Options for folder ${MARK} folder` }).waitFor();
  await p.getByLabel('Search chats on this device').fill(MARK);
  await p.locator('.history .hist').first().waitFor();
  await p.getByLabel('Search chats on this device').fill('');
  await p.locator('textarea').fill(`unsent draft ${MARK}`);
  await p.waitForTimeout(2500); // the draft is saved after a pause
  await p.reload(); // drafts, open chat and search cache must survive a reload only in encrypted form
  await p.locator('.user-text').first().waitFor({ timeout: 30000 }); // a device-key vault unlocks by itself
  const s = await snapshot(p);
  assert.ok(Object.keys(s.rec).some((k) => k.startsWith('idb:r0-vault/')), 'nothing was saved: the test checks nothing');
  assert.deepEqual(s.marks, [], `marker in plain text in: ${s.marks.join(', ')}`);
  r.saved = { records: Object.keys(s.rec).length, plaintext: 0 };

  // --- 3. panic: nothing left, whatever its name ---
  await p.locator('.msgs').click({ position: { x: 5, y: 5 } });
  await p.keyboard.press('Control+Shift+X');
  await p.getByRole('menuitem', { name: 'Press again to erase everything' }).first().waitFor();
  await p.keyboard.press('Control+Shift+X');
  await p.getByText('Erased.').waitFor({ timeout: 10000 });
  await p.waitForTimeout(2500); // past the second settings clear (panic.ts)
  const left = await inventory(p);
  await p.screenshot({ path: `${out}/atrest-erased.png`, caret: 'initial' });
  assert.deepEqual({ ...left, usage: undefined }, { local: [], session: [], dbs: [], caches: [], cookie: '', opfs: [], sw: 0, usage: undefined }, 'left after panic: ' + JSON.stringify(left));
  // WebKit's estimate keeps counting deleted databases (its files are gone: SA-wipedisk checked the disk), so Chromium only.
  if (left.usage !== undefined && browserName === 'chromium') assert.equal(left.usage, 0, 'storage estimate after panic');
  r.panic = left;
  await p.context().close();
}

// --- 2. incognito: no record changes except the credit wallet ---
{
  const p = await open('incognito');
  await send(p, 'a normal chat first, so every record exists');
  await p.waitForTimeout(2500);
  await setTool(p, 'Incognito', true); // APP-look: a switch behind the plus (it opens a new, incognito chat)
  await p.getByText('Incognito: this chat is not saved').first().waitFor();
  await p.waitForTimeout(1000);
  const before = await snapshot(p);
  await attachDoc(p); await send(p, `incognito ${MARK} about the document`);
  await p.getByRole('button', { name: 'Regenerate answer' }).last().click();
  await p.waitForTimeout(500); await idle(p);
  await ownActions(p); await p.getByRole('button', { name: 'Edit your last message' }).click(); // APP-look: shown on hover
  await p.locator('textarea').fill(`edited ${MARK} question`);
  await p.keyboard.press('Control+Enter'); await p.waitForTimeout(500); await idle(p);
  await useImageModel(p); await attachImage(p); await send(p, `image ${MARK}`);
  // APP-look: Compare is behind the plus (Tools > Compare models, then a model)
  await tool(p, 'Compare models'); await p.locator('.tools [role=menuitemradio]').nth(1).click();
  while (await p.locator('.tools').count()) { await p.keyboard.press('Escape'); await p.waitForTimeout(150); }
  await p.locator('.cmp-col').first().waitFor({ state: 'detached', timeout: 1000 }).catch(() => {});
  await p.locator('textarea').fill(`compare ${MARK}`);
  await p.keyboard.press('Control+Enter');
  await p.locator('.cmp-col').nth(1).waitFor({ timeout: 40000 });
  await idle(p);
  await p.locator('textarea').fill(`incognito draft ${MARK}`);
  await p.waitForTimeout(3500); // longer than the draft pause and the usage write
  await p.screenshot({ path: `${out}/atrest-incognito.png`, caret: 'initial' });
  const after = await snapshot(p);
  const changed = [...new Set([...Object.keys(before.rec), ...Object.keys(after.rec)])].filter((k) => before.rec[k] !== after.rec[k]);
  const allowed = (k) => k === 'idb:r0-vault/kv/credits' || /^local:r0-(last-checks|keylog-|config$|logged-blocks|revocation-at|compose-v1)/.test(k);
  assert.deepEqual(changed.filter((k) => !allowed(k)), [], 'an incognito chat changed stored data: ' + changed.join(', '));
  assert.deepEqual(after.marks, [], `incognito marker in plain text in: ${after.marks.join(', ')}`);
  r.incognito = { changed };
  await p.context().close();
}

console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
