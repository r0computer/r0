// P6g live smoke (operator credits only): restores operator credits from tools/operator-credits.ts, opens the Image
// tool, and makes one 512x512 image at NEAR AI. Checks: the panel names FLUX at NEAR AI and 12 credits, the sealed PNG
// is opened and shown from a local blob, nothing is sent to a chat model (the gateway log shows the 12 credits).
// usage: node tests/browser/prod-imagegen.mjs <app url> <out dir> --restore /tmp/r0-op
import { chromium } from './_browser.mjs';
import fs from 'node:fs';
import { acctItem } from './_acct.mjs';
const args = process.argv.slice(2);
const url = args[0], out = args[1], restore = args[args.indexOf('--restore') + 1];
if (!url || !out || !args.includes('--restore')) { console.error('usage: prod-imagegen.mjs <url> <out dir> --restore DIR'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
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
await p.locator('.image-toggle').click();
const panel = p.locator('.image-gen');
await panel.waitFor({ timeout: 5000 }).catch(() => fail('no image panel'));
const t = await panel.innerText();
if (!/FLUX\.2-klein-4B at NEAR AI, 12 credits per image/.test(t) || !/r0 cannot read it or see the image/.test(t)) await fail('panel: ' + t);
await panel.locator('textarea').fill('a small red boat on a calm lake');
await panel.getByRole('button', { name: 'Image size' }).click();
await p.getByRole('option', { name: /512 × 512/ }).click();
const t0 = Date.now();
await panel.getByRole('button', { name: 'Generate image' }).click();
await p.waitForFunction(() => document.querySelector('.image-gen img.image-result') || document.querySelector('.image-gen [role=alert]'), null, { timeout: 240000 }).catch(() => fail('no result'));
if (await panel.locator('[role=alert]').count()) await fail('generation failed: ' + await panel.locator('[role=alert]').innerText());
const img = await panel.locator('img.image-result').evaluate((i) => [i.naturalWidth, i.naturalHeight, i.src.slice(0, 5)]);
if (img[2] !== 'blob:' || img[0] < 256) await fail('image: ' + img);
if (await p.locator('.msg.user').count()) await fail('something was sent to the chat');
if (errors.length) await fail('page errors');
await p.screenshot({ path: `${out}/image.png`, caret: 'initial' });
console.log(JSON.stringify({ ok: true, ms: Date.now() - t0, size: img.slice(0, 2) }));
await b.close();
