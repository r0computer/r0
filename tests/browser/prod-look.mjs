// Production visual check without sending a chat: setup -> live enclave verification -> verify sheet. No inference call.
import { chromium } from './_browser.mjs';
const url = process.argv[2] ?? 'https://app.r0.computer/';
const out = process.argv[3] ?? '/tmp/r0-prod';
const b = await chromium.launch();
const errors = [];
const result = {};
for (const [size, viewport] of Object.entries({ mobile: { width: 390, height: 844 }, desktop: { width: 1280, height: 820 } })) {
  const p = await (await b.newContext({ viewport })).newPage();
  p.on('console', (m) => { if (m.type() === 'error' && !/429/.test(m.text())) errors.push(`${size}: ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`${size}: ${e}`));
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock|Device key only/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText(/Start without a lock|Device key only/).first().click();
  await p.locator('.badge').filter({ hasText: /Verified|Partly|Demo mode|Not verified:/ }).waitFor({ timeout: 60000 });
  result[size] = { badge: await p.locator('.badge').innerText(), font: await p.evaluate(() => getComputedStyle(document.body).fontFamily), fontsLoaded: await p.evaluate(async () => { await document.fonts.ready; return [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.weight}`); }) };
  await p.screenshot({ path: `${out}-${size}-chat.png`, caret: 'initial' });
  await p.locator('.badge').click(); await p.getByText('Re-verify now').waitFor();
  await p.screenshot({ path: `${out}-${size}-verify.png`, caret: 'initial' });
}
await b.close();
console.log(JSON.stringify({ result, errors }, null, 1));
if (errors.length) process.exit(1);
