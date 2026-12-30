// E2E (demo stack): U-micrace. The microphone must never stay on behind the user's back.
// getUserMedia is slowed down (as while the browser shows its permission prompt) and every track it hands out is
// counted. Checks: (1) two quick taps on the mic button open one recording only, and after Done no track is live;
// (2) Cancel while the permission prompt is still open leaves no live track once access is granted (lock and wipe
// unmount the chat screen, which takes the same path). In a browser without MediaRecorder (Playwright's WebKit) the
// stream must be closed again and the user told plainly.
// Usage: node tests/browser/micrace.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-micrace';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const errors = [];
const r = {};

const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const ctx = await b.newContext({ permissions: ['microphone'], extraHTTPHeaders: { 'x-forwarded-for': ip() } });
await ctx.addInitScript(() => {
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  window.__tracks = [];
  window.__gumCalls = 0;
  window.__gumDelay = 1500;
  // defined on the prototype: a plain assignment does not take in WebKit
  Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { configurable: true, writable: true, value: async (c) => {
    window.__gumCalls++;
    await new Promise((res) => setTimeout(res, window.__gumDelay));
    const s = await real(c);
    window.__tracks.push(...s.getTracks());
    return s;
  } });
});
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error' && !/integrity check/.test(m.text())) errors.push(m.text()); });
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });

// the voice model is not needed to record: mark it downloaded is not possible from outside, so go through consent once
await p.getByRole('button', { name: 'Voice input' }).click();
await p.getByText('Voice input on this device').waitFor();
await p.getByRole('button', { name: 'Download and start' }).click();
const live = () => p.evaluate(() => window.__tracks.filter((t) => t.readyState === 'live').length);
await p.getByText(/^Listening|This browser cannot record audio/).waitFor({ timeout: 120000 });
if (await p.getByText('This browser cannot record audio.').count()) {
  // Playwright's Linux WebKit has getUserMedia but no MediaRecorder: the stream it was given must be closed again
  await p.waitForTimeout(300);
  r.noRecorder = { gumCalls: await p.evaluate(() => window.__gumCalls), live: await live() };
  console.log(JSON.stringify({ r, errors }, null, 1));
  await b.close();
  assert.equal(r.noRecorder.live, 0, 'microphone left on when recording could not start');
  process.exit(errors.length ? 1 : 0);
}
await p.getByRole('button', { name: 'Cancel' }).click();
await p.waitForTimeout(300);
assert.equal(await live(), 0, 'track live after the first Cancel');

// (1) two quick taps while access is being asked for
const calls0 = await p.evaluate(() => window.__gumCalls);
const mic = p.getByRole('button', { name: 'Voice input' });
await mic.click();
await p.waitForTimeout(150);
if (await mic.isEnabled()) await mic.click({ timeout: 1000 }).catch(() => {});
await p.getByText(/^Listening/).waitFor();
await p.waitForTimeout(2000); // a second request, if any, has finished by now
r.callsForTwoTaps = (await p.evaluate(() => window.__gumCalls)) - calls0;
await p.getByRole('button', { name: 'Done' }).click();
await p.waitForFunction(() => !document.body.innerText.includes('Transcribing on this device'), null, { timeout: 60000 });
await p.waitForTimeout(300);
r.liveAfterDone = await live();

// (2) Cancel while the prompt is open: no Cancel button exists yet, so the panel shows a way out; Escape is the
// keyboard path. The access answer arrives after the user gave up: the stream must be closed at once.
await p.evaluate(() => { window.__gumDelay = 2500; });
const t0 = await p.evaluate(() => window.__tracks.length);
await mic.click();
await p.getByText('Asking for the microphone…').waitFor({ timeout: 2000 });
await p.screenshot({ path: `${out}/micrace-asking.png`, caret: 'initial' });
await p.getByRole('button', { name: 'Cancel' }).click();
await p.waitForTimeout(3500);
r.tracksAfterCancelDuringPrompt = (await p.evaluate(() => window.__tracks.length)) - t0;
r.liveAfterCancelDuringPrompt = await live();
r.listeningShown = await p.getByText(/^Listening/).count();

console.log(JSON.stringify({ r, errors }, null, 1));
await b.close();
assert.equal(r.callsForTwoTaps, 1, 'two taps opened two microphone streams');
assert.equal(r.liveAfterDone, 0, 'a microphone track is still live after Done');
assert.equal(r.liveAfterCancelDuringPrompt, 0, 'a microphone track is live after Cancel during the prompt');
assert.equal(r.listeningShown, 0, 'recording started after Cancel');
if (errors.length) process.exit(1);
