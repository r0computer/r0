// P2 (production, no message sent): the model picker groups by family with context, credits and "Reads images" tags.
// usage: node tests/browser/prod-picker.mjs <app url> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
const [url = 'https://app.r0.computer/', out = '/tmp/r0-prod-picker'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.model-btn').waitFor({ timeout: 30000 });
await p.waitForTimeout(20000); // let the background checks finish
await p.locator('.model-btn').click();
await p.locator('.picker-list').waitFor();
const groups = await p.locator('.picker-group').allInnerTexts();
const tagged = await p.locator('.picker-opt .tag.img').count();
await p.screenshot({ path: `${out}/picker-groups-desktop.png`, caret: 'initial' });
await p.keyboard.press('Escape');
await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(800);
await p.locator('.model-btn').click(); await p.locator('.picker-list').waitFor();
await p.screenshot({ path: `${out}/picker-groups-mobile.png`, caret: 'initial' });
const ok = groups.length > 1 && tagged > 0 && !errors.length;
console.log(JSON.stringify({ ok, groups, tagged, errors }));
await b.close();
process.exit(ok ? 0 : 1);
