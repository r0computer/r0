// Production check of voice input with Chromium's fake microphone: model download from app.r0.computer,
// transcription in the browser, no POST while recording or transcribing, nothing sent. Uses no live model request.
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const WAV = '/tmp/r0-voice-jfk.wav'; // made by tests/browser/voice.mjs
const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`] });
const ctx = await b.newContext({ permissions: ['microphone'], viewport: { width: 1280, height: 820 } });
const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e))); p.on('console', (m) => { if (m.type() === 'error' && !/status of 429/.test(m.text())) errors.push(m.text().slice(0, 300)); }); // 429: this server's free daily credits are spent
const reqs = []; p.on('request', (q) => reqs.push({ m: q.method(), u: new URL(q.url()).pathname, at: Date.now() }));
await p.goto('https://app.r0.computer/');
await p.getByText('Skip intro').click(); await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge').filter({ hasText: /Verified|Partly|Demo/ }).waitFor({ timeout: 60000 });
await p.waitForLoadState('networkidle'); await p.waitForTimeout(3000);
await p.getByRole('button', { name: 'Voice input' }).click();
await p.getByRole('button', { name: 'Download and start' }).click();
try { await p.getByText(/^Listening/).waitFor({ timeout: 180000 }); } catch (e) { console.log('STATE', await p.locator('footer').innerText(), JSON.stringify(reqs.filter((x) => x.u.startsWith('/voice/'))), errors); await p.screenshot({ path: '/tmp/prod-voice-fail.png' }); throw e; }
const t0 = Date.now();
await p.waitForTimeout(12000);
await p.getByRole('button', { name: 'Done' }).click();
await p.waitForFunction(() => document.querySelector('textarea')?.value.length > 20, null, { timeout: 120000 });
const text = await p.locator('textarea').inputValue();
const posts = reqs.filter((x) => x.at >= t0 && x.m !== 'GET');
assert.match(text.toLowerCase(), /ask not what your country can do for you/);
assert.deepEqual(posts, []);
assert.equal(await p.locator('.msg.user').count(), 0);
console.log(JSON.stringify({ text, postsWhileRecordingOrTranscribing: posts.length, voiceFiles: [...new Set(reqs.filter((x) => x.u.startsWith('/voice/')).map((x) => x.u))], errors }));
await b.close();
if (errors.length) process.exit(1);
