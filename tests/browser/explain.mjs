// U-explain: (app) each check in the verification sheet explains under Details, in one or two plain sentences, why it
// matters, and its "What this means" link points at its own docs section by #fragment only; (docs) that section is
// outlined in green with a fading soft background (static under reduced motion), sits below the sticky header, and
// shows a "Back to your check" link that closes the docs tab the app opened (or goes back).
// usage: node tests/browser/explain.mjs <app url> <out dir> [docs base: default the local staging build]
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';
import os from 'node:os';
import { everyCheck } from './_acct.mjs';

const [url, out = '/tmp/r0-explain', docsArg] = process.argv.slice(2);
if (!url) { console.error('usage: explain.mjs <app url> <out dir> [docs base]'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
const docs = docsArg ?? `file://${os.homedir()}/work/site/staging/r0-docs/`;
const phone = process.env.R0_DEVICE === 'iphone';
const tag = `${browserName}-${phone ? 'phone' : 'desktop'}`;
const bad = [], done = [];
const check = (ok, what) => (ok ? done : bad).push(what);
const explain = JSON.parse(fs.readFileSync(new URL('../../packages/attest/src/checkExplain.json', import.meta.url), 'utf8'));
const byId = Object.fromEntries(explain.groups.flatMap((g) => g.checks).map((c) => [c.id, c]));
const b = await chromium.launch();
const ctxOpts = phone ? {} : { viewport: { width: 1280, height: 860 } };

// 1. the app
{
  const ctx = await b.newContext(ctxOpts); const p = await ctx.newPage();
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 });
  if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge:not(.busy)').first().waitFor({ timeout: 60000 });
  await p.locator('.badge').first().click();
  await everyCheck(p); // APP-look: the check sheet's "Every check, one by one" holds the verification sheet
  await p.locator('.checks.plain > li').first().waitFor({ timeout: 30000 });
  const rows = await p.locator('.checks.plain > li').count();
  let explained = 0;
  for (let i = 0; i < rows; i++) {
    const li = p.locator('.checks.plain > li').nth(i);
    await li.locator('summary').click();
    const href = await li.locator('a.doclink').getAttribute('href');
    const m = /^https:\/\/docs\.r0\.computer\/verify\.html#(check-[a-z0-9-]+)$/.exec(href ?? '');
    const why = (await li.locator('.why').count()) ? (await li.locator('.why').innerText()).trim() : '';
    const label = await li.locator('.pc-more > div').first().innerText().catch(() => '');
    if (m && /simulated/i.test(label) && !/DEMO MODE/.test(label)) { check(!why, `row ${i}: no real-hardware reason under a simulated check`); continue; }
    if (m) {
      explained++;
      const c = Object.values(byId).find((x) => x.anchor === m[1]);
      check(!!c && why === c.why, `row ${i}: why text matches its docs section ${m[1]}`);
    } else check(!/\?/.test(href ?? ''), `row ${i}: link has no query string (${href})`);
  }
  check(explained >= 3, `${explained} of ${rows} checks link to their own section`);
  await p.locator('.checks.plain > li').first().scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${out}/${tag}-sheet-why.png`, caret: 'initial' });
  check(!errors.length, 'no app page errors ' + errors.join('; '));
  await ctx.close();
}

// 2. the docs page, opened at one check
const target = byId.debug.anchor;
{
  const ctx = await b.newContext(ctxOpts); const p = await ctx.newPage();
  // Opened the way the app opens it: a target=_blank, noopener link, so the docs tab has only this page in its history.
  await p.goto(`${docs}index.html`);
  await p.evaluate((h) => { const a = document.createElement('a'); a.href = h; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.id = 'opener'; a.textContent = 'open'; document.body.prepend(a); }, `${docs}verify.html#${target}`);
  const popup = ctx.waitForEvent('page');
  await p.locator('#opener').click();
  const d = await popup; await d.waitForLoadState();
  // wait until any smooth scroll has settled
  let last = -1; for (let i = 0; i < 30; i++) { const y = await d.evaluate(() => scrollY); if (y === last && y > 0) break; last = y; await d.waitForTimeout(150); }
  await p.close();
  const pp = d;
  const g = await pp.evaluate((id) => {
    const s = document.getElementById(id); const r = s.getBoundingClientRect(); const h = document.querySelector('header').getBoundingClientRect();
    const back = s.querySelector('.back-to-check'); const others = [...document.querySelectorAll('.check-sec')].filter((x) => x !== s && x.matches(':target')).length;
    const cs = getComputedStyle(s);
    return { target: s.matches(':target'), top: r.top, headerBottom: h.bottom, vh: innerHeight, border: cs.borderTopColor, anim: cs.animationName, backShown: getComputedStyle(back).display !== 'none', backText: back.textContent, others,
      otherBack: [...document.querySelectorAll('.check-sec:not(:target) .back-to-check')].some((a) => getComputedStyle(a).display !== 'none') };
  }, target);
  check(g.target, 'the section is the :target');
  check(g.top >= g.headerBottom - 1 && g.top < g.vh / 2, `section scrolled in below the header (top ${g.top.toFixed(0)}, header ${g.headerBottom.toFixed(0)})`);
  check(/47, 174, 106/.test(g.border), 'green outline: ' + g.border);
  check(g.anim === 'check-target', 'background fades (animation ' + g.anim + ')');
  check(g.backShown && g.backText === 'Back to your check', 'Back to your check shown on the target');
  check(!g.others && !g.otherBack, 'no other section highlighted or showing the back link');
  await pp.screenshot({ path: `${out}/${tag}-docs-target.png` });
  // reduced motion: same highlight, no animation
  await pp.emulateMedia({ reducedMotion: 'reduce' });
  check(await pp.evaluate((id) => getComputedStyle(document.getElementById(id)).animationName === 'none', target), 'no animation under reduced motion');
  // a tab the app opened (only this page in its history): the back link closes it
  const closed = pp.waitForEvent('close', { timeout: 5000 }).then(() => true, () => false);
  await pp.locator(`#${target} .back-to-check`).click();
  check(await closed, 'Back to your check closes the docs tab the app opened');
  await ctx.close();
}
// with history (the docs were reached from another page): the back link goes back
{
  const ctx = await b.newContext(ctxOpts); const p = await ctx.newPage();
  await p.goto(`${docs}index.html`);
  await p.goto(`${docs}verify.html#${target}`);
  await p.locator(`#${target} .back-to-check`).click();
  await p.waitForURL(/index\.html$/, { timeout: 5000 }).catch(() => {});
  check(/index\.html$/.test(p.url()), 'with history, Back to your check goes back: ' + p.url());
  await ctx.close();
}

await b.close();
console.log(JSON.stringify({ ok: !bad.length, tag, done: done.length, bad }, null, 1));
process.exit(bad.length ? 1 : 0);
