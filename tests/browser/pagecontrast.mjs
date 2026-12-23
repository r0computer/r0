// U-contrast: WCAG AA text contrast (the shared audit's check) on public pages that are not the app: r0.computer,
// docs, status, proof, agents. Phone (390) and desktop (1280). Read-only page loads, no model requests.
// Usage: node tests/browser/pagecontrast.mjs <url> [<url> ...]   (exit 1 on any low-contrast text)
import { chromium } from './_browser.mjs';
import { audit } from './_audit.mjs';
const urls = process.argv.slice(2);
if (!urls.length) { console.error('usage: pagecontrast.mjs <url> [<url> ...]'); process.exit(1); }
const b = await chromium.launch();
const problems = [];
for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 820 }]) {
  const ctx = await b.newContext({ viewport });
  for (const u of urls) {
    const p = await ctx.newPage(); const found = [];
    await p.goto(u, { waitUntil: 'networkidle', timeout: 45000 });
    await p.waitForTimeout(1000);
    await audit(p, `${viewport.width} ${u}`, found);
    problems.push(...found.filter((x) => x.includes('low contrast'))); // the other audit rules are the app's (one h1 ...)
    await p.close();
  }
  await ctx.close();
}
await b.close();
console.log(JSON.stringify({ ok: !problems.length, pages: urls.length * 2, problems }, null, 1));
process.exit(problems.length ? 1 : 0);
