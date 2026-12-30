// U-favicon: the r0 mark + "r0" in the sans font wherever the app shows its name (intro, setup/lock screen, side menu,
// page back links), the new icons are served, and screenshots of the lock screen and side menu.
// usage: node tests/browser/brand.mjs <app url> <out dir>   (R0_BROWSER=webkit R0_DEVICE=iphone for the phone run)
import { chromium, browserName } from './_browser.mjs';
import fs from 'node:fs';

const url = process.argv[2]; const out = process.argv[3] ?? '/tmp/r0-brand';
if (!url) { console.error('usage: brand.mjs <app url> <out dir>'); process.exit(1); }
fs.mkdirSync(out, { recursive: true });
const phone = process.env.R0_DEVICE === 'iphone';
const tag = `${browserName}${phone ? '-390' : '-1280'}`;
const bad = [];

// 1. icons and manifest
for (const [path, type, min] of [['/favicon.ico', /icon/, 500], ['/icons/icon.svg', /svg/, 300], ['/icons/apple-touch-icon.png', /png/, 1000], ['/icons/icon-192.png', /png/, 1000], ['/icons/icon-512.png', /png/, 1000], ['/icons/icon-maskable-512.png', /png/, 1000]]) {
  const r = await fetch(new URL(path, url));
  const n = (await r.arrayBuffer()).byteLength;
  if (r.status !== 200 || !type.test(r.headers.get('content-type') ?? '') || n < min) bad.push(`${path}: ${r.status} ${r.headers.get('content-type')} ${n} bytes`);
}
const man = await (await fetch(new URL('/manifest.webmanifest', url))).json();
if (!man.icons.some((i) => i.purpose === 'maskable')) bad.push('manifest: no maskable icon');
for (const i of man.icons) if ((await fetch(new URL(i.src, url))).status !== 200) bad.push(`manifest icon ${i.src} missing`);

const b = await chromium.launch();
const ctx = await b.newContext(phone ? {} : { viewport: { width: 1280, height: 800 } });
const shot = async (p, name) => { if (browserName === 'webkit' && process.env.R0_WEBKIT_SHOTS !== '1') return; await p.screenshot({ path: `${out}/${name}-${tag}.png`, caret: 'initial' }); };
/** Every .brand in view has the mark, says r0 and is set in the sans font; no monospace wordmark left. */
const check = async (p, where, sel = '.brand') => {
  const r = await p.evaluate((sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).map((e) => ({
    svg: !!e.querySelector('svg.mark path'), w: e.querySelector('svg.mark')?.getBoundingClientRect().width ?? 0,
    text: e.textContent.trim(), font: getComputedStyle(e).fontFamily, color: getComputedStyle(e.querySelector('svg.mark') ?? e).color,
  })), sel);
  if (!r.length) bad.push(`${where}: no ${sel}`);
  for (const x of r) {
    if (!x.svg) bad.push(`${where}: no mark`);
    if (x.text !== 'r0') bad.push(`${where}: text "${x.text}"`);
    if (/mono/i.test(x.font)) bad.push(`${where}: monospace font ${x.font}`);
    if (sel === '.brand' && (x.w < 20 || x.w > 30)) bad.push(`${where}: mark ${x.w}px`);
  }
};

const p = await ctx.newPage();
const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
await p.goto(url);
await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 });
if (await p.getByText('Skip intro').count()) { await check(p, 'intro'); await p.getByText('Skip intro').click(); }
await p.getByText('Start without a lock').waitFor();
await check(p, 'setup');
// APP-look screens2: the setup's one h1 is its title ("The key is yours"), the brand stands at the top as on the intro
if ((await p.getByRole('heading', { level: 1 }).count()) !== 1 || !(await p.getByRole('heading', { level: 1, name: 'The key is yours' }).count())) bad.push('setup: its one h1 is not the title');
await shot(p, 'u-favicon-lock');
await p.getByText('Start without a lock').click();
await p.locator('textarea').waitFor({ timeout: 60000 });

// side menu in a fresh page (WebKit screenshots trip the page watch once per page)
const q = await ctx.newPage();
q.on('pageerror', (e) => errors.push(String(e)));
await q.goto(url);
await q.locator('textarea').waitFor({ timeout: 30000 });
if (phone) { await q.getByRole('button', { name: 'Menu', exact: true }).click(); await q.locator('.drawer-head .brand').waitFor(); await q.waitForTimeout(400); }
await check(q, 'side menu', '.drawer-head .brand');
await shot(q, 'u-favicon-menu');
for (const h of ['how', 'verify', 'integrity', 'status']) { await q.goto(url + '#/' + h); await q.waitForFunction(() => [...document.querySelectorAll('a.back')].some((e) => e.getClientRects().length), null, { timeout: 30000 }); await q.waitForTimeout(300); await check(q, `#/${h} back link`, 'a.back'); }
// the favicon link the page declares
const icons = await q.evaluate(() => [...document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')].map((l) => l.getAttribute('href')));
for (const want of ['/favicon.ico', '/icons/icon.svg', '/icons/apple-touch-icon.png']) if (!icons.includes(want)) bad.push(`page does not link ${want}`);
if (errors.length) bad.push(...errors.map((e) => 'page error: ' + e));
await b.close();
console.log(JSON.stringify({ ok: !bad.length, tag, bad }));
process.exit(bad.length ? 1 : 0);
