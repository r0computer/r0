// E2E (demo stack): voice input. Chromium's fake microphone plays a known 11 s speech clip; the app downloads the
// model once (after consent), records, transcribes in the browser and puts the text in the message box.
// Checks: the transcript, that no request is made while recording or transcribing (none at all once the model is
// stored), nothing is sent automatically, a tampered model file is refused, Remove works.
// Usage: node tests/browser/voice.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { settingsPage } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-voice';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const FLAC = new URL('../fixtures/voice/jfk.flac', import.meta.url).pathname;
const WAV = '/tmp/r0-voice-jfk.wav';
const r = {};
const errors = [];

// 1. FLAC -> 16-bit PCM WAV, decoded by the browser itself (no audio tools needed on the machine)
if (!fs.existsSync(WAV)) {
  const b0 = await chromium.launch();
  const p0 = await b0.newPage();
  const wav = await p0.evaluate(async (bytes) => {
    const ctx = new OfflineAudioContext(1, 1, 48000);
    const a = await ctx.decodeAudioData(new Uint8Array(bytes).buffer);
    const pcm = a.getChannelData(0), sr = a.sampleRate;
    const pad = sr * 2; // 2 s of silence after the speech so a looping fake mic does not run into it again
    const n = pcm.length + pad;
    const buf = new DataView(new ArrayBuffer(44 + n * 2));
    const s = (o, t) => [...t].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
    s(0, 'RIFF'); buf.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); buf.setUint32(16, 16, true);
    buf.setUint16(20, 1, true); buf.setUint16(22, 1, true); buf.setUint32(24, sr, true); buf.setUint32(28, sr * 2, true);
    buf.setUint16(32, 2, true); buf.setUint16(34, 16, true); s(36, 'data'); buf.setUint32(40, n * 2, true);
    for (let i = 0; i < pcm.length; i++) buf.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
    return Array.from(new Uint8Array(buf.buffer));
  }, Array.from(fs.readFileSync(FLAC)));
  fs.writeFileSync(WAV, Buffer.from(wav));
  await b0.close();
}

const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`] });
async function open(viewport = { width: 1280, height: 820 }, touch = false) {
  const ctx = await b.newContext({ viewport, hasTouch: touch, permissions: ['microphone'], extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  if (process.env.R0_SW === '1') await ctx.addInitScript(() => localStorage.setItem('r0-sw-local', '1')); // with the offline worker (voice files must come from the voice cache)
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && !/integrity check/.test(m.text())) errors.push(m.text()); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await p.waitForLoadState('networkidle');
  return p;
}

const p = await open();
const reqs = [];
p.on('request', (q) => reqs.push({ m: q.method(), u: new URL(q.url()).pathname, at: Date.now() }));
await p.getByRole('button', { name: 'Voice input' }).click();
await p.getByText('Voice input on this device').waitFor();
assert.equal(reqs.filter((x) => x.u.startsWith('/voice/')).length, 0, 'downloaded before consent');
await p.screenshot({ path: `${out}/35-voice-consent-desktop.png` });
await p.getByRole('button', { name: 'Download and start' }).click();
await p.getByRole('progressbar').waitFor();
await p.screenshot({ path: `${out}/36-voice-download-desktop.png` });
await p.getByText(/^Listening/).waitFor({ timeout: 120000 });
const recStart = Date.now();
const downloaded = reqs.filter((x) => x.u.startsWith('/voice/')).map((x) => x.u);
await p.waitForTimeout(1500);
await p.screenshot({ path: `${out}/37-voice-listening-desktop.png` });
await p.waitForTimeout(10500);
await p.getByRole('button', { name: 'Done' }).click();
await p.getByText('Transcribing on this device…').waitFor().catch(() => {});
await p.waitForFunction(() => document.querySelector('textarea')?.value.length > 20, null, { timeout: 120000 });
const text = await p.locator('textarea').inputValue();
const during = reqs.filter((x) => x.at >= recStart && !x.u.startsWith('/voice/'));
assert.match(text.toLowerCase(), /ask not what your country can do for you/, 'transcript: ' + text);
assert.equal(during.filter((x) => x.m !== 'GET').length, 0, 'POST while recording/transcribing: ' + JSON.stringify(during));
assert.equal(await p.locator('.msg.user').count(), 0, 'voice text was sent automatically');
await p.screenshot({ path: `${out}/38-voice-transcribed-desktop.png` });
r.first = { transcript: text, downloaded: [...new Set(downloaded)], requestsWhileRecordingOrTranscribing: during.length };

// second time: model stored on the device, no requests at all
await p.locator('textarea').fill('');
const n0 = reqs.length;
await p.getByRole('button', { name: 'Voice input' }).click();
await p.getByText(/^Listening/).waitFor({ timeout: 30000 });
await p.waitForTimeout(4000);
await p.getByRole('button', { name: 'Stop recording and transcribe' }).click();
await p.waitForFunction(() => document.querySelector('textarea')?.value.length > 3, null, { timeout: 120000 });
assert.deepEqual(reqs.slice(n0).map((x) => x.u), [], 'requests on second use');
r.second = { transcript: await p.locator('textarea').inputValue(), requests: 0 };

// after a reload the stored model is used: only static same-origin reads (app code chunks and /voice/ files)
// production runs a service worker that serves cached files (the app registers it on https only); use it here too
await p.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; });
await p.reload();
assert.ok(await p.evaluate(() => !!navigator.serviceWorker.controller), 'service worker not controlling the page');
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await p.waitForLoadState('networkidle');
const n1 = reqs.length;
const sw = [];
p.on('response', (res) => { const u = new URL(res.url()).pathname; if (/^\/(voice|assets)\//.test(u)) sw.push([u, res.fromServiceWorker()]); });
await p.locator('textarea').fill('');
await p.getByRole('button', { name: 'Voice input' }).click();
await p.getByText(/^Listening/).waitFor({ timeout: 30000 });
await p.waitForTimeout(3000);
await p.getByRole('button', { name: 'Stop recording and transcribe' }).click();
await p.waitForFunction(() => document.querySelector('textarea')?.value.length > 3, null, { timeout: 120000 });
const after = reqs.slice(n1);
assert.ok(after.every((x) => x.m === 'GET' && /^\/(voice|assets)\//.test(x.u)), 'unexpected requests after reload: ' + JSON.stringify(after));
assert.ok(sw.some(([u, viaSw]) => u.endsWith('ort-wasm-simd-threaded.js') && viaSw), 'runtime loader not served by the service worker: ' + JSON.stringify(sw));
r.afterReload = { requests: after.map((x) => x.u), fromServiceWorker: sw };

// Cancel drops the recording
await p.locator('textarea').fill('keep me');
await p.getByRole('button', { name: 'Voice input' }).click();
await p.getByText(/^Listening/).waitFor();
await p.getByRole('button', { name: 'Cancel' }).click();
await p.waitForTimeout(500);
assert.equal(await p.locator('textarea').inputValue(), 'keep me');

// Settings: stored; Remove; next use asks again
await settingsPage(p, 'Voice input'); // APP-look: a row of Settings; its page holds the voice settings
await p.getByText('The voice model is stored on this device.').waitFor();
await p.getByRole('button', { name: 'Remove voice model' }).click();
await p.getByText(/not downloaded/).waitFor();
await p.keyboard.press('Escape');
assert.equal(await p.evaluate(async () => (await caches.keys()).includes('r0-voice-v1')), false);
await p.getByRole('button', { name: 'Voice input' }).click();
await p.getByText('Voice input on this device').waitFor();
await p.getByRole('button', { name: 'Not now' }).click();
r.remove = 'ok';

// a tampered model file is refused (Playwright routes do not see requests a service worker handles: skipped with R0_SW=1)
if (process.env.R0_SW !== '1') {
const t = await open();
await t.route('**/voice/whisper-tiny-en/vocab.json', async (route) => { const res = await route.fetch(); const body = Buffer.from(await res.body()); body[100] ^= 1; await route.fulfill({ response: res, body }); });
await t.getByRole('button', { name: 'Voice input' }).click();
await t.getByRole('button', { name: 'Download and start' }).click();
await t.getByText('The voice model failed its integrity check, so it was not used.').waitFor({ timeout: 120000 });
assert.equal(await t.evaluate(async () => { const c = await caches.open('r0-voice-v1'); return !!(await c.match('/voice/whisper-tiny-en/vocab.json')); }), false, 'tampered file was cached');
r.tamper = 'refused';
} else r.tamper = 'skipped (service worker on)';

// mobile layout of the consent panel
const m = await open({ width: 360, height: 640 }, true);
await m.getByRole('button', { name: 'Voice input' }).click();
await m.getByText('Voice input on this device').waitFor();
assert.equal(await m.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false, 'mobile overflow');
await m.screenshot({ path: `${out}/39-voice-consent-mobile.png` });
r.mobile = 'ok';

console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
if (errors.length) process.exit(1);
