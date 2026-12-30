// P6f (demo stack with the simulated second provider: R0_DEMO_SECOND_PROVIDER=1): an audio file from the attach
// button becomes a card (name, size, model, credits, what happens); Transcribe checks the simulated enclave, sends the
// file sealed, and puts the transcript into the message box (not sent). A file over the limit is refused on the spot.
// usage: node tests/browser/transcribe.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
const [url = 'http://127.0.0.1:14173/', out = '/tmp/r0-transcribe'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const r = {};
for (const [tag, viewport] of [['desktop', { width: 1280, height: 860 }], ['mobile', { width: 390, height: 844 }]]) {
  const ctx = await b.newContext({ viewport, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  const fail = async (m) => { console.log('FAIL', tag, m, errors); await p.screenshot({ path: `${out}/${tag}-fail.png`, caret: 'initial' }).catch(() => {}); await b.close(); process.exit(1); };
  const sent = []; p.on('request', (q) => { if (q.url().includes('/api/relay')) sent.push(q.postData()?.length ?? 0); });
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
  await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 }).catch(() => {});
  const accept = await p.locator('input[type=file]').first().getAttribute('accept');
  if (!/audio\/\*/.test(accept ?? '')) await fail('file picker does not take audio: ' + accept);
  // too large: refused before anything is read or sent
  await p.locator('input[type=file]').first().setInputFiles({ name: 'long.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(1_500_000, 1) });
  await p.getByText(/limit is 1\.4 MB/).waitFor({ timeout: 5000 }).catch(() => fail('no size message'));
  // a small clip
  await p.locator('input[type=file]').first().setInputFiles({ name: 'voice memo.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(48_000, 7) });
  const card = p.locator('.audio-chip');
  await card.waitFor({ timeout: 5000 }).catch(() => fail('no audio card'));
  const ct = await card.innerText();
  if (!/voice memo\.m4a/.test(ct) || !/48 KB/.test(ct) || !/2 credits/.test(ct) || !/Demo mode: a simulator .* Do not use real recordings/.test(ct)) await fail('card text: ' + ct);
  await p.screenshot({ path: `${out}/${tag}-audio-card.png`, caret: 'initial' });
  const before = sent.length;
  await card.getByRole('button', { name: 'Transcribe' }).click();
  await p.waitForFunction(() => /Demo transcript/.test(document.querySelector('textarea')?.value ?? ''), null, { timeout: 60000 }).catch(() => fail('no transcript in the message box'));
  const draft = await p.locator('textarea').inputValue();
  if (!/received \d+ bytes of audio named voice_memo\.m4a/.test(draft)) await fail('transcript: ' + draft);
  if (await card.count()) await fail('card still shown');
  if (await p.locator('.msg.user').count()) await fail('something was sent to the chat');
  if (sent.length <= before) await fail('no relay request for the audio');
  if (errors.length) await fail('page errors');
  await p.screenshot({ path: `${out}/${tag}-transcript.png`, caret: 'initial' });
  r[tag] = 'ok';
  await ctx.close();
}
console.log(JSON.stringify({ ok: true, ...r }));
await b.close();
