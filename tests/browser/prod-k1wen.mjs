// K1-wen production check, nothing sent: at 390 px, "wen token" and other crypto words show no stock chip; WENc,
// NVDA and "amd hissesi" still do. The match runs on the device against keldrin's real list (one list request).
// Usage: node tests/browser/prod-k1wen.mjs https://app.r0.computer/
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2];
if (!url) { console.error('usage: prod-k1wen.mjs <app url>'); process.exit(2); }
const b = await chromium.launch();
try {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText(/Start without a lock|Device key only/).first().click();
  await p.locator('.badge').filter({ hasText: /Verified/ }).waitFor({ timeout: 60000 });
  const box = p.locator('textarea').first(), chip = p.locator('.stock-chip');
  await box.fill('is NVDA up today?'); // waits until the device has the list
  await chip.first().waitFor({ timeout: 60000 });
  const seen = {};
  for (const t of ['wen token', 'WEN TOKEN?', 'gm, wen moon', '$WEN', 'buy now', 'all in on it', 'tron price', 'Target price for ETH?']) {
    await box.fill(''); await chip.first().waitFor({ state: 'detached' });
    await box.fill(t); await p.waitForTimeout(1500);
    seen[t] = await chip.allInnerTexts();
    assert.deepEqual(seen[t], [], `no chip for "${t}"`);
  }
  for (const [t, want] of [['is WENc real?', 'Check WENc with keldrin'], ['amd hissesi', /AMDc/], ['NVDA stock', /NVDAc/]]) {
    await box.fill(''); await p.waitForTimeout(800);
    await box.fill(t); await chip.first().waitFor();
    const got = await chip.first().innerText(); seen[t] = [got];
    if (typeof want === 'string') assert.equal(got, want); else assert.match(got, want);
  }
  console.log(JSON.stringify({ ok: true, seen }));
} finally { await b.close(); }
