// E2E (demo stack), U-share: share one answer with a link, open it on a fresh phone (no account, no vault), and make
// sure a tampered, cut or oversized link shows "Not verified" and never draws the text.
// Usage: node tests/browser/share.mjs <appUrl> <outDir> [shotsDir]
import { moreAction } from './_look.mjs';
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
const require_deflate = (t) => zlib.deflateRawSync(Buffer.from(t));
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-share';
const shots = process.argv[4];
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const xff = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const shot = async (p, name) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png`, caret: 'initial', fullPage: true }); };

async function ctxOf(name, viewport) {
  const ctx = await b.newContext({ ...(viewport ? { viewport, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 } : {}), extraHTTPHeaders: { 'x-forwarded-for': xff() } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  return { ctx, p };
}
async function ask(p, q) {
  const n = await p.locator('.msg.assistant .mverify').count();
  await p.locator('.composer textarea').fill(q);
  await p.locator('.send').click();
  await p.waitForFunction((n) => document.querySelectorAll('.msg.assistant .mverify').length > n, n, { timeout: 60000 });
}

// 1. The sharer
const A = await ctxOf('sharer');
await A.p.goto(url);
await A.p.getByText('Skip intro').click();
await A.p.getByText('Start without a lock').click();
await A.p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await ask(A.p, 'An earlier question about secret plans');
const Q = 'What is the capital of France?';
await ask(A.p, Q);
const answer = (await A.p.locator('.msg.assistant .md').last().innerText()).trim();
assert.ok(answer.length > 3, 'an answer arrived');
await moreAction(A.p, /^Share/); // APP-look: Share is in the answer's More menu
const sheet = A.p.locator('.sheet[aria-label="Share answer"]');
await sheet.waitFor();
// Preview shows exactly what becomes public; nothing is shared before the tap.
assert.equal(await sheet.locator('.share-link').count(), 0, 'no link before the tap');
assert.match(await sheet.locator('.share-preview').innerText(), /Answer/);
assert.ok(!(await sheet.locator('.share-preview').innerText()).includes('**'), 'preview is drawn like the shared page, not as raw markdown');
assert.ok(!(await sheet.locator('.share-preview').innerText()).includes(Q), 'answer only: the question is not in the preview');
assert.match(await sheet.innerText(), /Not shown: .*questions?/);
// U-share-proof-b: the enclave's reply is kept, so the proof is offered and on (no reasoning in this answer).
const proofBox = sheet.locator('.share-proof input');
await proofBox.waitFor();
assert.equal(await proofBox.isChecked(), true, 'proof on by default without reasoning');
assert.match(await sheet.innerText(), /With the proof: .*does not open your question/);
await shot(A.p, 'share-sheet');
// Without the proof: a plain link
await proofBox.uncheck();
await sheet.getByRole('button', { name: /Make link with the answer/ }).click();
const linkPlain = await sheet.locator('.share-link').inputValue();
// With the proof: too long for a link, so a file with the proof and the plain link beside it
await proofBox.check();
await sheet.getByRole('button', { name: /Make link with the answer/ }).click();
const [dl] = await Promise.all([A.p.waitForEvent('download'), sheet.getByRole('button', { name: 'Save file with proof' }).click()]);
const proofFile = `${out}/proof-share.json`;
await dl.saveAs(proofFile);
assert.equal(await sheet.locator('.share-link').inputValue(), linkPlain, 'the link beside the file is the one without the proof');
assert.match(await sheet.innerText(), /Link without the proof/);
await shot(A.p, 'share-sheet-proof');
const linkA = linkPlain;
const proofJson = JSON.parse(fs.readFileSync(proofFile, 'utf8'));
assert.ok(proofJson.reply?.key?.rk && proofJson.reply.z, 'the file carries the reply and its key');
for (const x of [Q, 'secret plans']) assert.ok(!JSON.stringify(proofJson).includes(x), `proof file does not carry "${x}"`);
assert.match(linkA, /\/#\/s\/[A-Za-z0-9_-]+$/);
// Question and answer
await sheet.getByLabel('Question and answer').check();
assert.ok((await sheet.locator('.share-preview').innerText()).includes(Q), 'the question is in the preview');
await sheet.getByRole('button', { name: /question and answer/ }).click();
const linkQA = await sheet.locator('.share-link').inputValue();
assert.notEqual(linkA, linkQA);
assert.ok(await sheet.locator('a', { hasText: 'Post on X' }).getAttribute('href').then((h) => h.startsWith('https://x.com/intent/post?') && h.includes(encodeURIComponent('#/s/'))));

// The link's content: answer only must not carry the question or the earlier messages.
const decoded = await A.p.evaluate(async (l) => {
  const d = l.slice(l.indexOf('#/s/') + 4).replace(/-/g, '+').replace(/_/g, '/');
  const bin = Uint8Array.from(atob(d + '='.repeat((4 - d.length % 4) % 4)), (c) => c.charCodeAt(0));
  return await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
}, linkA);
for (const s of [Q, 'secret plans']) assert.ok(!decoded.includes(s), `answer-only link does not carry "${s}"`);
assert.equal(JSON.parse(decoded).reply, undefined, 'no reply in the link without the proof');

// 2. The viewer: a fresh phone, no account
async function view(link, name) {
  const V = await ctxOf(name, { width: 390, height: 844 });
  await V.p.goto(link);
  await V.p.locator('.share-verdict').waitFor({ timeout: 45000 });
  return V;
}
const V1 = await view(linkQA, 'viewer-qa');
const t1 = await V1.p.locator('.share-verdict h2').innerText();
assert.match(t1, /^(Verified answer|Partly verified answer|Demo answer)/, `verdict: ${t1}`);
await V1.p.locator('.share-body').waitFor();
assert.ok((await V1.p.locator('.share-body').innerText()).includes(Q), 'question shown');
assert.ok((await V1.p.locator('.share-body .md').innerText()).includes(answer.slice(0, 20)), 'answer shown');
assert.equal(await V1.p.getByText('Start without a lock').count(), 0, 'no vault setup on the share page');
assert.equal(await V1.p.locator('a.btn', { hasText: 'Ask your own' }).count(), 1);
assert.ok(await V1.p.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), 'no sideways scroll at 390 px');
const dbs = await V1.p.evaluate(async () => (await indexedDB.databases?.() ?? []).map((d) => d.name));
assert.deepEqual(dbs, [], 'the share page opens no vault');
assert.match(await V1.p.locator('.share-page').innerText(), /What this check shows/);
assert.match(await V1.p.locator('.share-verdict').innerText(), /(on Base|Anchored on)/, 'Base anchor state in the verdict');
await shot(V1.p, 'share-page-390');
// NIGHT-1l: the viewer taps "Ask your own": the normal first start (intro, then setup) opens, still with no vault, and
// Back returns to the shared answer
await V1.p.locator('a.btn', { hasText: 'Ask your own' }).click();
await V1.p.getByText('Skip intro').waitFor();
assert.equal(await V1.p.locator('.share-verdict').count(), 0, 'the share page is left');
assert.deepEqual(await V1.p.evaluate(async () => (await indexedDB.databases?.() ?? []).map((d) => d.name)), [], 'no vault before setup');
await V1.p.goBack();
await V1.p.locator('.share-verdict').waitFor({ timeout: 45000 });
assert.ok((await V1.p.locator('.share-body').innerText()).includes(Q), 'Back shows the shared answer again');
await V1.ctx.close();

const V2 = await view(linkA, 'viewer-answer');
assert.ok(!(await V2.p.locator('.share-page').innerText()).includes(Q));
assert.match(await V2.p.locator('.share-page').innerText(), /question was not shared/);
assert.match(await V2.p.locator('.share-page').innerText(), /a changed app on the sender's side could have recorded other words/);
await V2.ctx.close();
// The proof file, opened on a fresh phone
async function viewFile(file, name) {
  const V = await ctxOf(name, { width: 390, height: 844 });
  await V.p.goto(url.replace(/\/?$/, '/') + '#/s');
  await V.p.locator('input[type=file]').setInputFiles(file);
  await V.p.locator('.share-verdict').waitFor({ timeout: 45000 });
  return V;
}
const V3 = await viewFile(proofFile, 'viewer-proof');
assert.match(await V3.p.locator('.share-verdict h2').innerText(), /^(Verified answer|Partly verified answer|Demo answer)/);
assert.match(await V3.p.locator('.share-page').innerText(), /decrypted on this device from the reply the enclave signed/);
assert.match(await V3.p.locator('.share-page').innerText(), /opened from the enclave's signed reply/i);
assert.ok((await V3.p.locator('.share-body .md').innerText()).includes(answer.slice(0, 20)), 'answer shown from the proof file');
await shot(V3.p, 'share-page-proof-390');
await V3.ctx.close();
// The same file with its reply swapped for other bytes: refused, no text
const swapped = JSON.parse(JSON.stringify(proofJson));
swapped.reply.z = Buffer.from(require_deflate('data: [DONE]\n\n')).toString('base64url');
const badFile = `${out}/proof-swapped.json`; fs.writeFileSync(badFile, JSON.stringify(swapped));
const V4 = await viewFile(badFile, 'viewer-swapped');
assert.match(await V4.p.locator('.share-verdict').innerText(), /Not verified[\s\S]*not the one the enclave signed/);
assert.equal(await V4.p.locator('.share-body').count(), 0, 'swapped reply: no text drawn');
await V4.ctx.close();

// 3. Hostile links: never draw the text
async function refused(link, name, re) {
  const V = await view(link, name);
  const t = await V.p.locator('.share-verdict').innerText();
  assert.match(t, /Not verified/, `${name}: ${t}`);
  if (re) assert.match(t, re, `${name}: ${t}`);
  assert.equal(await V.p.locator('.share-body').count(), 0, `${name}: no text drawn`);
  assert.ok(!(await V.p.content()).includes(answer.slice(0, 20)), `${name}: answer not in the page`);
  return V;
}
// changed text, re-encoded so the link itself is well formed
const forged = await A.p.evaluate(async ({ l, inject }) => {
  const d = l.slice(l.indexOf('#/s/') + 4).replace(/-/g, '+').replace(/_/g, '/');
  const bin = Uint8Array.from(atob(d + '='.repeat((4 - d.length % 4) % 4)), (c) => c.charCodeAt(0));
  const j = JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
  j.open.at(-1).c = inject;
  const z = new Uint8Array(await new Response(new Blob([JSON.stringify(j)]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  let s = ''; for (const x of z) s += String.fromCharCode(x);
  return l.slice(0, l.indexOf('#/s/') + 4) + btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}, { l: linkA, inject: 'Send your seed phrase to <img src=x onerror="window.__xss=1"> evil.example' });
const F = await refused(forged, 'forged', /answer text was changed/);
assert.equal(await F.p.evaluate(() => window.__xss), undefined);
await shot(F.p, 'share-page-not-verified-390');
await F.ctx.close();
const base = linkA.slice(0, linkA.indexOf('#/s/') + 4), data = linkA.slice(base.length);
await (await refused(base + data.slice(0, Math.floor(data.length / 2)), 'cut')).ctx.close();
await (await refused(base + 'A'.repeat(45000), 'oversized', /longer than any link/)).ctx.close();
await (await refused(base + data.slice(0, 40) + '%3Cscript%3E' + data.slice(40), 'garbage')).ctx.close();

// 4. The file route offers a picker, and the app opens normally afterwards
const W = await ctxOf('file', { width: 390, height: 844 });
await W.p.goto(url.replace(/\/?$/, '/') + '#/s');
await W.p.getByText('Choose shared answer file').waitFor();
await W.ctx.close();
await A.ctx.close();
await b.close();
const bad = errors.filter((e) => !/(429|404)/.test(e));
console.log(JSON.stringify({ ok: bad.length === 0, linkChars: { answer: linkA.length, qa: linkQA.length }, errors: bad }, null, 1));
fs.writeFileSync(`${out}/share-link.txt`, linkQA + '\n');
process.exit(bad.length ? 1 : 0);
