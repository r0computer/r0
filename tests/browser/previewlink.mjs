// E2E (demo stack), FIX-previewlink: the owner's preview link in the ways a phone wallet browser can open it, at 390 px:
//  A. fresh browser opened with the link (intro and first-run setup after it)
//  B. fresh browser, the link opened after the intro, before setup
//  C. app set up and open, then the link in the same tab
//  D. app open in tab 1, the link opened in a second tab, then back to tab 1 (no reload by the user)
//  E. the config already in this browser's cache before the link is taken (a set-up app reopened with the link)
// Each time the swap chip must read "on Base" and one line must say the preview is on; off, an unknown or old link and
// a cut-off link each say so too. Public swaps stay off.
//   R0_TRADE_PREVIEW_TOKEN=tp_demo_token_0123456789abcdef R0_RPC_BASE=http://127.0.0.1:9 R0_RPC_BASE_SEPOLIA=http://127.0.0.1:9 bash scripts/demo-stack.sh start
// Usage: [R0_BROWSER=webkit R0_DEVICE=iphone] node tests/browser/previewlink.mjs <appUrl> [--repro]
//   --repro: report each scenario's result without the new notice checks (to compare with an older build)
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const repro = process.argv.includes('--repro');
const TOKEN = process.env.R0_TRADE_PREVIEW_TOKEN ?? 'tp_demo_token_0123456789abcdef';
const LINK = url + '#/trade-preview/' + TOKEN;
const ON = /Owner preview is on: swaps use Base mainnet and real funds\./;
const OFF = /Owner preview is off: swaps use the test network\./;
const UNKNOWN = /This preview link is unknown or no longer valid\. Swaps stay on the test network\./;

const b = await chromium.launch();
const errors = [];
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
async function context() {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  return ctx;
}
async function tab(ctx) {
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => errors.push(String(e)));
  return p;
}
const ready = (p) => p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
async function setup(p) {
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await ready(p);
}
/** Which network the chip offers for a swap typed now: 'base' or 'test'. */
async function net(p) {
  const box = p.getByRole('textbox', { name: 'Message' });
  await box.fill(''); await box.fill('buy 20 USDC of ETH');
  const c = p.locator('.swap-chip');
  await c.getByText(/on Base\. Real funds|Test network only/).waitFor();
  const t = await c.innerText();
  await box.fill('');
  return /on Base\. Real funds/.test(t) ? 'base' : 'test';
}
async function line(p, re) {
  if (repro) return;
  const n = p.locator('.preview-note');
  await n.filter({ hasText: re }).waitFor({ timeout: 15000 });
  const box = await n.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 390, 'the line fits 390 px');
}
const res = {};
async function scenario(name, f) {
  const ctx = await context();
  try { res[name] = await f(ctx); } catch (e) { res[name] = 'ERROR ' + String(e?.message ?? e).split('\n')[0]; }
  await ctx.close();
}

try {
  const cfg = await (await fetch(url + 'api/config')).json();
  assert.ok(!cfg.tradeMainnet, 'mainnet trades are open on this stack');
  assert.match(cfg.tradePreview, /^[0-9a-f]{64}$/);

  await scenario('A fresh with link', async (ctx) => {
    const p = await tab(ctx); await p.goto(LINK); await setup(p);
    const n = await net(p); await line(p, ON); return n;
  });
  await scenario('B link after intro, before setup', async (ctx) => {
    const p = await tab(ctx); await p.goto(url); await p.getByText('Skip intro').click();
    await p.getByText('Start without a lock').waitFor();
    await p.goto(LINK); await p.waitForFunction(() => !location.hash.includes('trade-preview'));
    await p.waitForLoadState('load');
    if (await p.getByText('Skip intro').isVisible().catch(() => false)) await p.getByText('Skip intro').click();
    await p.getByText('Start without a lock').click(); await ready(p);
    const n = await net(p); await line(p, ON); return n;
  });
  await scenario('C open app, link in same tab', async (ctx) => {
    const p = await tab(ctx); await p.goto(url); await setup(p);
    assert.equal(await net(p), 'test');
    await p.goto(LINK); await p.waitForFunction(() => !location.hash.includes('trade-preview'));
    await ready(p);
    const n = await net(p); await line(p, ON); return n;
  });
  await scenario('D link in a second tab, back to the first', async (ctx) => {
    const p = await tab(ctx); await p.goto(url); await setup(p);
    assert.equal(await net(p), 'test');
    const q = await tab(ctx); await q.goto(LINK); await q.waitForFunction(() => !location.hash.includes('trade-preview'));
    await ready(q);
    const nq = await net(q);
    await p.bringToFront(); await p.waitForTimeout(1500); await ready(p);
    const np = await net(p); if (!repro) await line(p, ON);
    return `tab2 ${nq}, tab1 ${np}`;
  });
  await scenario('E cached config, reopened with link', async (ctx) => {
    const p = await tab(ctx); await p.goto(url); await setup(p);
    await p.close();
    const q = await tab(ctx); await q.goto(LINK); await ready(q);
    const n = await net(q); await line(q, ON); return n;
  });
  await scenario('F off, unknown, cut-off', async (ctx) => {
    const p = await tab(ctx); await p.goto(LINK); await setup(p);
    assert.equal(await net(p), 'base');
    await p.goto(url + '#/trade-preview/off'); await p.waitForFunction(() => !location.hash.includes('trade-preview')); await ready(p);
    const off = await net(p); await line(p, OFF);
    await p.goto(url + '#/trade-preview/old_token_0123456789abcdefXYZ'); await p.waitForFunction(() => !location.hash.includes('trade-preview')); await ready(p);
    const old = await net(p); await line(p, UNKNOWN);
    await p.goto(url + '#/trade-preview/' + TOKEN.slice(0, 12)); await p.waitForFunction(() => !location.hash.includes('trade-preview')); await ready(p);
    const cut = await net(p); await line(p, UNKNOWN);
    return `off ${off}, old ${old}, cut ${cut}`;
  });
  await scenario('G another device stays on the test network', async (ctx) => {
    const p = await tab(ctx); await p.goto(url); await setup(p);
    const n = await net(p);
    if (!repro) assert.equal(await p.locator('.preview-note').count(), 0, 'no preview line without a link');
    return n;
  });
  console.log(JSON.stringify(res, null, 1));
  if (!repro) {
    assert.deepEqual(res, {
      'A fresh with link': 'base', 'B link after intro, before setup': 'base', 'C open app, link in same tab': 'base',
      'D link in a second tab, back to the first': 'tab2 base, tab1 base', 'E cached config, reopened with link': 'base',
      'F off, unknown, cut-off': 'off test, old test, cut test', 'G another device stays on the test network': 'test',
    });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ ok: true }));
  }
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); }
