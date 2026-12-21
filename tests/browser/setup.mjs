// U3 (demo stack): first-run lock choice. Without a passkey-capable authenticator the device key is the main choice and
// says a passkey can be added later; with one (virtual, PRF, on localhost) the passkey is shown first as recommended and
// sets up a passkey vault. The wallet option is under "Other options". Live model count: see prod-setup.mjs.
// usage: node tests/browser/setup.mjs <app url on localhost> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
const [url = 'http://localhost:14173/', out = '/tmp/r0-setup'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
const r = {};
const start = async (withPasskey) => {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}` } });
  const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(String(e)));
  if (withPasskey) {
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  }
  await p.goto(url);
  await p.getByText('Skip intro').click();
  await p.getByRole('button', { name: /Device key only/ }).waitFor();
  await p.waitForTimeout(300);
  return { ctx, p };
};
{
  const { ctx, p } = await start(false);
  if (await p.getByRole('button', { name: /Use a passkey/ }).count()) await fail('passkey offered without an authenticator');
  if (!/switch to a passkey later in Account/.test(await p.locator('.onboard').innerText())) await fail('no later-passkey note');
  if (await p.getByRole('button', { name: 'Use a wallet signature' }).count()) await fail('wallet not behind Other options');
  await p.getByRole('button', { name: 'Other options' }).click();
  await p.getByRole('button', { name: 'Use a wallet signature' }).waitFor();
  await p.screenshot({ path: `${out}/setup-no-passkey-mobile.png`, caret: 'initial' });
  r.noPasskey = 'device key first, wallet under Other options';
  await ctx.close();
}
{
  const { ctx, p } = await start(true);
  const pk = p.getByRole('button', { name: /Use a passkey/ });
  await pk.waitFor();
  if (!/Recommended/.test(await pk.innerText())) await fail('passkey not marked recommended');
  const order = await p.locator('.onboard .btn').allInnerTexts();
  if (!/passkey/i.test(order[0])) await fail('passkey not first: ' + order);
  await p.screenshot({ path: `${out}/setup-passkey-mobile.png`, caret: 'initial' });
  await pk.click();
  await p.locator('.model-btn').waitFor({ timeout: 30000 });
  const method = await p.evaluate(() => new Promise((res) => { const o = indexedDB.open('r0-vault'); o.onsuccess = () => { const g = o.result.transaction('meta').objectStore('meta').get('vault'); g.onsuccess = () => { o.result.close(); res(g.result?.method); }; }; }));
  if (method !== 'passkey') await fail('vault method ' + method);
  r.passkey = 'recommended, first, sets up a passkey vault';
  await ctx.close();
}
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, ...r }));
await b.close();
