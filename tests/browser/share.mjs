// E2E (demo stack), U-share: share one answer with a link, open it on a fresh phone (no account, no vault), and make
// sure a tampered, cut or oversized link shows "Not verified" and never draws the text.
// Usage: node tests/browser/share.mjs <appUrl> <outDir> [shotsDir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
await A.p.getByText('Device key only').click();
await A.p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await ask(A.p, 'An earlier question about secret plans');
const Q = 'What is the capital of France?';
await ask(A.p, Q);
const answer = (await A.p.locator('.msg.assistant .md').last().innerText()).trim();
assert.ok(answer.length > 3, 'an answer arrived');
await A.p.locator('.msg.assistant').last().locator('.share-act').click();
const sheet = A.p.locator('.sheet[aria-label="Share answer"]');
await sheet.waitFor();
// Preview shows exactly what becomes public; nothing is shared before the tap.
assert.equal(await sheet.locator('.share-link').count(), 0, 'no link before the tap');
assert.match(await sheet.locator('.share-preview').innerText(), /Answer/);
assert.ok(!(await sheet.locator('.share-preview').innerText()).includes(Q), 'answer only: the question is not in the preview');
assert.match(await sheet.innerText(), /Not shown: .*questions?/);
await shot(A.p, 'share-sheet');
await sheet.getByRole('button', { name: /Make link with the answer/ }).click();
const linkA = await sheet.locator('.share-link').inputValue();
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
assert.equal(await V1.p.getByText('Device key only').count(), 0, 'no vault setup on the share page');
assert.equal(await V1.p.locator('a.btn', { hasText: 'Ask your own' }).count(), 1);
assert.ok(await V1.p.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), 'no sideways scroll at 390 px');
const dbs = await V1.p.evaluate(async () => (await indexedDB.databases?.() ?? []).map((d) => d.name));
assert.deepEqual(dbs, [], 'the share page opens no vault');
assert.match(await V1.p.locator('.share-page').innerText(), /What this check shows/);
assert.match(await V1.p.locator('.share-verdict').innerText(), /(on Base|Anchored on)/, 'Base anchor state in the verdict');
await shot(V1.p, 'share-page-390');
await V1.ctx.close();

const V2 = await view(linkA, 'viewer-answer');
assert.ok(!(await V2.p.locator('.share-page').innerText()).includes(Q));
assert.match(await V2.p.locator('.share-page').innerText(), /question was not shared/);
await V2.ctx.close();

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
