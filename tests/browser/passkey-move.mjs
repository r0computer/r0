// P4b (demo stack, on localhost so WebAuthn accepts the origin; a virtual authenticator with PRF):
// 1. A device-key vault with two chats and a payment wallet is moved to a passkey from Account. Another r0 tab is
//    closed to its lock screen. The database then holds the passkey lock, no device key, and the same record names;
//    after a reload the passkey unlocks the same chats and wallet.
// 2. A move that keeps meeting changes from another writer gives up after its tries and leaves the vault as it was.
// usage: node tests/browser/passkey-move.mjs <app url on localhost> <out dir>
import { chromium } from './_browser.mjs';
import { mkdirSync } from 'node:fs';
import { accountPage, walletBtn } from './_acct.mjs';
const [url = 'http://localhost:14173/', out = '/tmp/r0-passkey-move'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const errors = [];
const fail = async (m) => { console.log('FAIL', m, errors); await b.close(); process.exit(1); };
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;

async function freshPage(ctx) {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e)));
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  return p;
}
const dbState = (p) => p.evaluate(() => new Promise((res) => {
  const o = indexedDB.open('r0-vault');
  o.onsuccess = () => {
    const d = o.result, t = d.transaction(['kv', 'meta']);
    const k = t.objectStore('kv').getAllKeys(), m = t.objectStore('meta').get('vault'), dk = t.objectStore('meta').get('deviceKey');
    t.oncomplete = () => { const r = { version: d.version, names: k.result.map(String).sort(), method: m.result?.method, deviceKey: !!dk.result }; d.close(); res(r); };
  };
}));
async function setup(p) {
  await p.goto(url);
  await p.getByText(/Skip intro|Start without a lock/).first().waitFor({ timeout: 30000 }); if (await p.getByText('Skip intro').count()) await p.getByText('Skip intro').click();
  await p.getByText('Start without a lock').click();
  await p.getByText(/Demo mode: not private|Verified|Partly/).first().waitFor({ timeout: 30000 });
}
async function send(p, text, n) {
  await p.locator('textarea').fill(text);
  await p.locator('.send').click();
  await p.locator('.msg.assistant').nth(n).getByRole('button', { name: 'Copy answer' }).waitFor({ timeout: 40000 });
  await p.locator('.send:not(.stop)').waitFor();
}
// APP-look: Account shows rows; the lock and its move are on Account > Lock, the payment wallet on Account > Wallet
// (a wallet kept on this device under its row "For credits only")
const openAccount = async (p) => { await accountPage(p, 'Lock'); await p.getByText(/Locked with/).first().waitFor({ timeout: 10000 }); };
const openWallet = (p) => accountPage(p, 'Wallet');
const r = {};

// ---- 1. move ----
{
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await freshPage(ctx);
  await setup(p);
  await send(p, 'first chat R0PROBEMOVE', 0);
  await p.getByRole('button', { name: 'Menu', exact: true }).click(); await p.getByText('New chat').first().click();
  await send(p, 'second chat', 0);
  await openWallet(p);
  await (await walletBtn(p, 'Create a wallet on this device')).click();
  await p.locator('.wallet-card').waitFor();
  const addr = (await p.locator('.wallet-card .mono').first().innerText()).trim();
  const before = await dbState(p);
  if (before.method !== 'device' || !before.deviceKey) await fail('start state ' + JSON.stringify(before));
  const other = await ctx.newPage(); other.on('pageerror', (e) => errors.push(String(e)));
  await other.goto(url); await other.locator('.model-btn').waitFor({ timeout: 30000 });
  await openAccount(p);
  await p.screenshot({ path: `${out}/account-move-offer-mobile.png`, caret: 'initial' });
  await p.getByRole('button', { name: 'Lock with a passkey instead' }).click();
  await p.getByText('Done: your history is now locked with the passkey.').waitFor({ timeout: 60000 });
  if (!(await p.getByText('Locked with a passkey').count())) await fail('Account does not show the new lock');
  await p.screenshot({ path: `${out}/account-moved-mobile.png`, caret: 'initial' });
  const after = await dbState(p);
  if (after.method !== 'passkey' || after.deviceKey || after.version !== before.version + 1) await fail('after ' + JSON.stringify(after));
  if (JSON.stringify(after.names) !== JSON.stringify(before.names)) await fail('record names changed');
  r.records = after.names.length;
  // The other tab was closed to its lock screen.
  await other.getByText(/Unlock|passkey/i).first().waitFor({ timeout: 15000 });
  r.otherTab = (await other.locator('body').innerText()).slice(0, 80).replace(/\s+/g, ' ');
  // This tab keeps working: a new chat is saved under the new key and read back after a reload.
  await p.keyboard.press('Escape');
  await p.getByRole('button', { name: 'Menu', exact: true }).click(); await p.getByText('New chat').first().click();
  await send(p, 'third chat after the move', 0);
  await p.reload();
  await p.getByRole('button', { name: /Unlock/i }).first().click();
  await p.locator('.user-text', { hasText: 'third chat after the move' }).waitFor({ timeout: 30000 }); // APP-look: the chat itself (the menu's hidden list also holds its title)
  if (!(await p.getByText(/first chat R0PROBEMOVE/).count())) await fail('old chat not readable after the move');
  await openWallet(p);
  await p.locator('.wallet-card').waitFor({ timeout: 10000 });
  if ((await p.locator('.wallet-card .mono').first().innerText()).trim() !== addr) await fail('wallet lost');
  r.unlockedWithPasskey = true;
  await ctx.close();
}

// ---- 2. conflict: nothing changes ----
{
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
  const p = await freshPage(ctx);
  await setup(p);
  await send(p, 'chat that must survive', 0);
  const before = await dbState(p);
  // Another writer (a stand-in for an older tab) keeps changing a record (one read first, so the whole re-seal lies between its read and the commit); it reopens the database after each upgrade.
  // (Run in the active page: a background page's timers are throttled and would rarely write in time.)
  await p.evaluate(() => {
    const go = () => { const o = indexedDB.open('r0-vault'); o.onsuccess = () => { const d = o.result; d.onversionchange = () => { d.close(); setTimeout(go, 0); }; const tick = () => { if (window.__noiseOff) return; try { d.transaction('kv', 'readwrite').objectStore('kv').put('noise' + Math.random(), 'aa-noise'); setTimeout(tick, 1); } catch { /* closed */ } }; tick(); }; };
    go();
    window.__stopNoise = () => { window.__noiseOff = true; };
  });
  await openAccount(p);
  await p.getByRole('button', { name: 'Lock with a passkey instead' }).click();
  await p.getByText(/Nothing was changed/).waitFor({ timeout: 60000 });
  await p.evaluate(() => window.__stopNoise());
  const after = await dbState(p);
  if (after.method !== 'device' || !after.deviceKey) await fail('conflict changed the lock ' + JSON.stringify(after));
  await p.reload();
  await p.getByText('chat that must survive').first().waitFor({ timeout: 30000 });
  r.conflict = 'unchanged (version ' + after.version + ', was ' + before.version + ')';
  await ctx.close();
}
if (errors.length) await fail('page errors');
console.log(JSON.stringify({ ok: true, ...r }));
await b.close();
