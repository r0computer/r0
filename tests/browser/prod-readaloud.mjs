// P6h live smoke (operator credits only): restores operator credits, asks the default model for one short sentence,
// then reads the answer aloud with Tinfoil's text to speech (one part, 2 credits). Checks: the button shows the cost,
// it turns into Stop while reading and back when done, no error note (Chromium plays the sealed WAV).
// usage: node tests/browser/prod-readaloud.mjs <app url> <out dir> --restore /tmp/r0-op
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const args = process.argv.slice(2);
const url = args[0], out = args[1], restore = args[args.indexOf('--restore') + 1];
if (!url || !out || !args.includes('--restore')) { console.error('usage: prod-readaloud.mjs <url> <out dir> --restore DIR'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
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
await p.locator('textarea').fill('Reply with one short friendly sentence about the sea.');
await p.keyboard.press('Enter');
await p.locator('.send:not(.stop)').waitFor({ timeout: 180000 });
const btn = p.locator('.msg.assistant .read-aloud').last();
await btn.waitFor({ timeout: 60000 }).catch(() => fail('no Read aloud button'));
const label = await btn.innerText();
if (!/Read aloud · 2 cr/.test(label)) await fail('label: ' + label);
const t0 = Date.now();
await btn.click();
await p.locator('.msg.assistant .read-aloud.on').waitFor({ timeout: 10000 }).catch(() => fail('no Stop state'));
await p.locator('.msg.assistant .read-aloud:not(.on)').last().waitFor({ timeout: 180000 }).catch(() => fail('reading did not finish'));
const notes = (await p.locator('.note, .notice, [role=alert]').allInnerTexts()).join(' | ');
if (/failed|could not|refused/i.test(notes)) await fail('error: ' + notes);
if (errors.length) await fail('page errors');
await p.screenshot({ path: `${out}/readaloud.png`, caret: 'initial' });
console.log(JSON.stringify({ ok: true, ms: Date.now() - t0, answer: (await p.locator('.msg.assistant .md').last().innerText()).slice(0, 100) }));
await b.close();
