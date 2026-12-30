// E2E (demo stack): the first screen while the app itself is still on its way. The app's file is held back with a
// route, so each moment is reached on purpose, not by timing.
// Usage: node tests/browser/firstpaint.mjs <appUrl> <outDir>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
const url = process.argv[2] ?? 'http://127.0.0.1:14175/';
const b = await chromium.launch(), errors = [];
async function open(opts = {}, path = '') {
  const ctx = opts.ctx ?? await b.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage(); p.setDefaultTimeout(15000);
  p.on('pageerror', (e) => { if (!opts.fail) errors.push(String(e)); });
  let release; const held = new Promise((r) => { release = r; }); const got = [];
  p.on('request', (r) => got.push(r.url()));
  await p.route(/\/assets\/App-[^/]+\.js$/, async (r) => { await held; await (opts.fail ? r.abort() : r.continue()); });
  await p.goto(url + path, { waitUntil: 'commit' });
  return { p, ctx, release, got };
}
const step = (p) => p.locator('.step-count').innerText();

// Go on in the intro before the app is there: the step is kept when the app takes over.
{
  const { p, release, got } = await open();
  await p.getByText('Skip intro').waitFor();
  assert.match(await step(p), /Step 1 of/);
  await p.getByRole('button', { name: /^(Next|Continue)/ }).click();
  await p.getByText('Step 2 of').waitFor();
  assert.ok(!got.some((u) => /\/api\//.test(u)), 'the first screen asks r0 for nothing');
  release();
  await p.waitForResponse(/\/api\/config/);
  await p.waitForTimeout(500);
  assert.match(await step(p), /Step 2 of/);
  assert.equal(await p.getByText('Skip intro').count(), 1);
  assert.ok(!got.some((u) => /\/assets\/accounts-/.test(u)), 'wallet code is not part of the start');
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.composer textarea').waitFor();
}
// Skip before the app is there: "Loading", then the setup screen, never the intro again. Then a returning user.
{
  const { p, ctx, release } = await open();
  await p.getByText('Skip intro').click();
  await p.locator('.start').waitFor();
  release();
  await p.getByText('Start without a lock').click();
  await p.locator('.composer textarea').waitFor();
  const again = await open({ ctx });
  await again.p.locator('.start').waitFor();
  assert.equal(await again.p.getByText('Skip intro').count(), 0);
  again.release();
  await again.p.locator('.start').waitFor({ state: 'detached' });
}
// A page opened by address does not show the intro first.
{
  const { p, release } = await open({}, '#/how');
  await p.locator('.start').waitFor();
  assert.equal(await p.getByText('Skip intro').count(), 0);
  release();
  await p.locator('.start').waitFor({ state: 'detached' });
}
// The app cannot be loaded: a message and a way to try again instead of an empty page.
{
  const { p, release } = await open({ fail: true });
  await p.getByText('Skip intro').waitFor();
  release();
  await p.getByText('r0 could not be loaded').waitFor();
  await p.unroute(/\/assets\/App-[^/]+\.js$/);
  await p.getByRole('button', { name: 'Try again' }).click();
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').waitFor();
}
assert.deepEqual(errors, []);
console.log('ok', browserName);
await b.close();
