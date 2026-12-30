// U-badge, production, no message sent: screenshots of the model list and one model's sheet at phone size, and the
// chip's text next to the sheet's heading for every listed model (they must agree).  usage: prod-chiplook.mjs <out dir>
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const out = process.argv[2] ?? '/tmp/r0look';
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 }); const p = await ctx.newPage();
p.setDefaultTimeout(15000);
await p.goto('https://app.r0.computer/'); await p.getByText('Skip intro').click(); await p.getByText(/Start without a lock|Device key only/).first().click();
await p.locator('.badge').filter({ hasText: /Verified|Partly/ }).waitFor({ timeout: 40000 });
await p.locator('.model-btn').click(); await p.locator('.picker-list').waitFor();
await p.waitForFunction(() => ![...document.querySelectorAll('.picker-opt .hw')].some((e) => /Checking/.test(e.textContent)), null, { timeout: 50000 }).catch(() => {});
await p.screenshot({ path: `${out}/list.png`, caret: 'initial' });
const n = await p.locator('.picker-opt').count(), rows = [];
for (let i = 0; i < n; i++) {
  const row = p.locator('.picker-opt').nth(i), name = (await row.locator('.opt-name').innerText()).trim(), chip = (await row.locator('.hw').innerText()).trim();
  await row.locator('.hw-btn').click(); const d = p.getByRole('dialog'); await d.waitFor();
  const head = await d.locator('.sheet-body h2').innerText(), label = await d.getAttribute('aria-label'), op = (await d.locator('.operator').innerText().catch(() => '')).slice(0, 44);
  if (i === 1) await p.screenshot({ path: `${out}/sheet.png`, caret: 'initial' });
  rows.push({ name, chip, head, ok: label.endsWith(name) && head.replace(', ', ' · ').split(':')[0] === chip, op }); await p.keyboard.press('Escape'); await d.waitFor({ state: 'detached' });
}
for (const r of rows) console.log(JSON.stringify(r));
await b.close(); assert.ok(rows.every((r) => r.ok));
