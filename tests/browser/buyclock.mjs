// NIGHT-2ag (demo stack): a phone whose clock is 12 minutes slow buys credits. (1) With the server's Date header readable
// the purchase stops before anything is prepared or signed, with a plain sentence. (2) Without it (header removed) the
// wallet signs, r0 refuses the payment as expired, and the screen says the clock is probably slow, not
// 'payment invalid: expired'. The fake facilitator on 127.0.0.1:18547 must never be asked. Start the stack with
//   R0_X402_FACILITATOR=http://127.0.0.1:18547 R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18545
// Usage: node tests/browser/buyclock.mjs <appUrl>
import { chromium, browserName } from './_browser.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { acctItem, accountPage, walletBtn } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
let asked = 0;
const fac = createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', () => {
  if (!q.url.endsWith('/supported')) asked++;
  const a = q.url.endsWith('/supported') ? { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} } : { isValid: false, invalidReason: 'unexpected' };
  s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(a)); }); }).listen(18547, '127.0.0.1');
const SLOW = `(() => { const off = -12 * 60_000, D = Date;
  class F extends D { constructor(...a) { if (a.length) super(...a); else super(D.now() + off); } static now() { return D.now() + off; } }
  globalThis.Date = F; })();`;
const b = await chromium.launch();
async function run(withDate) {
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const errors = []; p.on('pageerror', (e) => errors.push(String(e)));
  await p.addInitScript(SLOW);
  await p.route('https://sepolia.base.org/**', (r) => r.abort());
  if (!withDate) await p.route('**/api/config', async (r) => { const res = await r.fetch(); const h = { ...res.headers() }; delete h.date; await r.fulfill({ response: res, headers: h }); });
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  await accountPage(p, 'Wallet');
  await (await walletBtn(p, 'Create a wallet on this device')).click();
  await p.locator('.wallet-card').waitFor();
  if (await p.getByRole('button', { name: 'Skip for now' }).count()) await p.getByRole('button', { name: 'Skip for now' }).click();
  await p.getByRole('button', { name: 'Buy credits' }).click(); await p.locator('.cr-tile').first().click(); /* APP-look: a pack's tile opens its page */
  await p.getByText(/Pays from/).waitFor();
  await p.locator('.packs button').first().click();
  const said = withDate
    ? 'The clock on this device is about 12 minutes slow, so a payment signed now would arrive already expired. Set the date and time on this device to automatic, reload r0, then buy again. Nothing was signed or paid.'
    : 'The payment arrived already expired: the clock on this device is probably slow. Set the date and time to automatic, reload r0, then buy again. Nothing was paid.';
  await p.getByText(said).waitFor({ timeout: 120000 });
  assert.equal(await p.getByText(/payment invalid/).count(), 0, 'no code words on screen');
  if (withDate) assert.equal(await p.getByText(/Preparing blinded credits|Signing the payment/).count(), 0, 'nothing prepared or signed');
  await p.screenshot({ path: `/tmp/r0-buyclock-${withDate ? 'before' : 'after'}.png`, caret: 'initial' });
  assert.deepEqual(errors, []);
  await p.close();
}
await run(true);
await run(false);
assert.equal(asked, 0, 'the payment service was never asked');
await b.close(); fac.close();
console.log(JSON.stringify({ ok: true, browser: browserName, said: 'stopped before signing; expired payment named as a slow clock' }));
