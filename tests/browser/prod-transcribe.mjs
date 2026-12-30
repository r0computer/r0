// P6f live smoke (operator credits only): restores operator credits from tools/operator-credits.ts, attaches a short
// generated WAV (a tone, no speech: this proves the sealed round trip, not transcription quality) and transcribes it
// through Tinfoil's router. Checks: the card names Whisper at Tinfoil and 10 credits, the transcript lands in the
// message box, nothing is sent to a chat model (the gateway log shows the 10 credits).
// usage: node tests/browser/prod-transcribe.mjs <app url> <out dir> --restore /tmp/r0-op
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const args = process.argv.slice(2);
const url = args[0], out = args[1], restore = args[args.indexOf('--restore') + 1];
if (!url || !out || !args.includes('--restore')) { console.error('usage: prod-transcribe.mjs <url> <out dir> --restore DIR'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
// 2 s, 16 kHz mono 16-bit WAV: a 220 Hz tone with a slow wobble
const sr = 16000, n = sr * 2, wav = Buffer.alloc(44 + n * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 220 * i / sr) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * i / sr))), 44 + i * 2);
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 390, height: 844 } })).newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
const fail = async (m) => { console.log('FAIL', m, errors); await p.screenshot({ path: `${out}/fail.png`, caret: 'initial' }).catch(() => {}); await b.close(); process.exit(1); };
const drawer = async () => { const m = p.getByRole('button', { name: 'Menu', exact: true }); if (await m.isVisible()) await m.click(); };
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 120000 });
await drawer(); await acctItem(p, 'Settings');
await p.getByRole('heading', { name: 'Your data' }).waitFor();
await p.getByRole('button', { name: 'Restore from a backup' }).click();
await p.getByLabel('Backup file').setInputFiles(`${restore}/credits.r0backup.json`);
await p.locator('#bk-open').fill(fs.readFileSync(`${restore}/pass`, 'utf8').trim());
await p.getByRole('button', { name: 'Restore', exact: true }).click();
await p.getByText(/Restored: .*\d+ credits/).waitFor({ timeout: 120000 }).catch(() => fail('restore operator credits'));
await p.keyboard.press('Escape');
await p.goto(url);
await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 120000 });
await p.locator('input[type=file]').first().setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: wav });
const card = p.locator('.audio-chip');
await card.waitFor({ timeout: 5000 }).catch(() => fail('no audio card'));
const ct = await card.innerText();
if (!/Whisper large v3 turbo at Tinfoil, 10 credits/.test(ct) || !/r0 cannot hear it/.test(ct)) await fail('card: ' + ct);
const t0 = Date.now();
await card.getByRole('button', { name: 'Transcribe' }).click();
await p.waitForFunction(() => !document.querySelector('.audio-chip') || /Transcribe$/.test(document.querySelector('.audio-chip button.btn')?.textContent ?? ''), null, { timeout: 180000 }).catch(() => fail('no result'));
if (await card.count()) await fail('transcription failed: ' + (await p.locator('.notice, .note, [role=status]').allInnerTexts()).join(' | ').slice(0, 400));
const draft = await p.locator('textarea').inputValue();
await p.waitForTimeout(500);
if (await p.locator('.msg.user').count()) await fail('something was sent to the chat');
if (errors.length) await fail('page errors');
await p.screenshot({ path: `${out}/transcript.png`, caret: 'initial' });
console.log(JSON.stringify({ ok: true, ms: Date.now() - t0, transcript: draft.slice(0, 80) }));
await b.close();
