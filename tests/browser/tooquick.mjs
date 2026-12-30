// E2E (demo stack), U-tooquick: a message sent in the same moment an answer ends is sent, not refused as "being answered in
// another tab". Four profiles at once, four messages each.
// Usage: node tests/browser/tooquick.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
const b = await chromium.launch(); const tally = {};
await Promise.all([1, 2, 3, 4].map(async (k) => {
  const c = await b.newContext({ extraHTTPHeaders: { 'x-forwarded-for': `198.18.66.${k + Math.floor(Math.random() * 200)}` } }); const p = await c.newPage();
  await p.goto(process.argv[2] ?? 'http://127.0.0.1:14175/'); await p.getByText('Skip intro').click(); await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode/ }).waitFor();
  await p.locator('textarea').fill('first'); await p.locator('textarea').press('Enter'); await p.locator('.send.stop').waitFor();
  for (let i = 0; i < 4; i++) {
    // sends in the same task in which the button changes back
    const r = await p.evaluate((i) => new Promise((ok) => {
      const n = document.querySelectorAll('.msg.user').length, box = document.querySelector('.composer textarea');
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(box, 'next ' + i); box.dispatchEvent(new Event('input', { bubbles: true }));
      const o = new MutationObserver(() => { const s = document.querySelector('.send:not(.stop)'); if (!s) return; o.disconnect(); s.click();
        setTimeout(() => ok(document.querySelectorAll('.msg.user').length > n ? 'sent' : 'refused: ' + (document.querySelector('.toast')?.innerText ?? 'no message')), 900); });
      o.observe(document.querySelector('.composer'), { subtree: true, childList: true, attributes: true });
    }), i);
    tally[r] = (tally[r] ?? 0) + 1;
    if (r !== 'sent') break;
  }
}));
console.log(browserName, tally); await b.close(); if (Object.keys(tally).some((k) => k !== 'sent')) process.exit(1);
