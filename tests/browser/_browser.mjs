// U-safari: every browser test launches through here. R0_BROWSER=webkit runs it in Playwright WebKit
// (scripts/webkit-run.sh); R0_DEVICE=iphone adds an iPhone viewport, touch and user agent.
// Playwright's WebKit is newer than the Safari on most iPhones: it has ReadableStream async iteration, which
// iOS Safari lacks (the U-safari bug). Unless R0_WEBKIT_MODERN=1, it is removed before any page script runs.
import { chromium as realChromium, webkit, devices } from 'playwright';

const which = process.env.R0_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const iphone = process.env.R0_DEVICE === 'iphone';
const OLD_SAFARI = `(() => { const p = ReadableStream.prototype; delete p[Symbol.asyncIterator]; delete p.values; })();`;

// Playwright's screenshot() in WebKit appends <style>body {}</style> to the head for a moment (from its isolated world,
// to sync animations), and r0's page watch rightly reports a foreign style. So in WebKit runs screenshots are skipped
// unless R0_WEBKIT_SHOTS=1 (then expect the page-watch notice after the first one).
// Safari does not know the viewport key interactive-widget (a Chrome hint r0 sets for the on-screen keyboard) and logs
// it as a console error; harmless, so WebKit runs drop exactly that message before tests see it.
const NOISE = /^Viewport argument key "interactive-widget" not recognized and ignored\.$/;
function quiet(page) {
  if (which !== 'webkit') return page;
  const on = page.on.bind(page);
  page.on = (ev, f) => on(ev, ev === 'console' ? (m) => { if (!NOISE.test(m.text())) f(m); } : f);
  if (process.env.R0_WEBKIT_SHOTS !== '1') page.screenshot = async () => Buffer.alloc(0);
  return page;
}
// NIGHT-46b: R0_TEXT_PX=32 runs any test at that browser text size (16 is the default, 32 = 200%, WCAG 1.4.4), so
// screens that need their own mock node (wallet cards) get the large-text audit too. Chromium only (CDP).
const TEXT_PX = Math.round(Number(process.env.R0_TEXT_PX) || 0);
async function bigText(page) {
  if (!TEXT_PX || which !== 'chromium') return page;
  const s = await page.context().newCDPSession(page); await s.send('Page.enable');
  await s.send('Page.setFontSizes', { fontSizes: { standard: TEXT_PX, fixed: Math.round(TEXT_PX * 13 / 16) } });
  return page;
}
async function prep(ctx) {
  const np = ctx.newPage.bind(ctx);
  ctx.newPage = async (...a) => quiet(await bigText(await np(...a)));
  if (which === 'webkit' && process.env.R0_WEBKIT_MODERN !== '1') await ctx.addInitScript(OLD_SAFARI);
  return ctx;
}
// NIGHT-47b: R0_PHONE_W=320 narrows every phone-sized context (viewport width up to 430 px) to that width, so tests
// written for 390 px also cover the smallest phones still in use (320 px: iPhone SE 1st gen, small Androids).
const PHONE_W = Math.round(Number(process.env.R0_PHONE_W) || 0);
function narrow(o) {
  const v = o?.viewport;
  return PHONE_W && v && v.width <= 430 ? { ...o, viewport: { ...v, width: PHONE_W } } : o;
}
function deviceOpts(o = {}) {
  if (!iphone) return narrow(o);
  const { defaultBrowserType, ...d } = devices['iPhone 15'];
  return narrow({ ...d, ...o, viewport: o.viewport ?? d.viewport });
}
function wrapBrowser(b) {
  return new Proxy(b, {
    get(t, k) {
      if (k === 'newContext') return async (o) => prep(await t.newContext(deviceOpts(o)));
      if (k === 'newPage') return async (o) => { const ctx = await prep(await t.newContext(deviceOpts(o))); const p = await ctx.newPage(); p.close = async (...a) => { await ctx.close(...a); }; return p; };
      const v = t[k]; return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

export const browserName = which;
export const chromium = {
  name: () => which,
  async launch(o = {}) {
    if (which === 'chromium') return wrapBrowser(await realChromium.launch(o));
    const { args, ...rest } = o; // Chromium flags do not apply
    process.env.PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = '1';
    return wrapBrowser(await webkit.launch({ ...rest, executablePath: new URL('../../scripts/webkit-run.sh', import.meta.url).pathname }));
  },
};
