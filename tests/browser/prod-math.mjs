// U-math and U-midanswer live smoke (operator credits only, ONE message): asks the default model for formulas, opens a new
// chat while it answers, then goes back: the answer is in its own chat and its TeX is shown as formulas.
// usage: node tests/browser/prod-math.mjs <app url> <out dir> --restore /tmp/r0-op
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const args = process.argv.slice(2);
const url = args[0], out = args[1], restore = args[args.indexOf('--restore') + 1];
if (!url || !out || !args.includes('--restore')) { console.error('usage: prod-math.mjs <url> <out dir> --restore DIR'); process.exit(2); }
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
await p.locator('textarea').fill('Write the quadratic formula and Euler\'s identity in LaTeX, one line each. No other text.');
await p.keyboard.press('Enter');
await p.locator('.send.stop').waitFor();
await drawer(); await p.getByRole('button', { name: 'New chat', exact: true }).click();
if (await p.locator('.user-text').count()) await fail('the new chat shows the old question');
await p.locator('.send:not(.stop)').waitFor({ timeout: 180000 });
await p.waitForTimeout(500);
if (await p.locator('.user-text').count()) await fail('the finished answer took over the screen');
await drawer(); await p.locator('.hrow .hist').first().click();
await p.getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 30000 }).catch(() => fail('no answer in its chat'));
await p.waitForTimeout(1500);
const r = await p.evaluate(() => ({ math: document.querySelectorAll('.md math').length, raw: [...document.querySelectorAll('.math-src')].map((e) => e.textContent), text: document.querySelector('.msg.assistant .md').innerText.slice(0, 200), warn: document.querySelectorAll('.page-watch').length }));
await p.screenshot({ path: `${out}/math.png`, caret: 'initial' });
if (!r.math || r.warn || errors.length) await fail(JSON.stringify(r));
console.log(JSON.stringify({ ok: true, ...r }));
await b.close();
