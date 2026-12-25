// E2E, TRACK-zk: make a track card on #/track with an old wallet from a test list (1,000 keys held by this test),
// then check it on a fresh device. Every request of the page and its workers is recorded: none may carry the old
// address (any form), its public key or its signature, and none may leave the app's origin.
// Refused: an outsider wallet, a card whose wallet was changed, a changed proof.
// Usage: node tests/browser/track.mjs <appUrl> [shotsDir]   (any app build: demo stack or vite preview)
import { chromium, browserName } from './_browser.mjs';
import { audit as sharedAudit } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { hashMessage, recoverPublicKey } from 'viem';
import { treeRoot, treeNodes } from '../../tools/track-tree.mjs';

const url = (process.argv[2] ?? 'http://127.0.0.1:14173/').replace(/\/$/, '') + '/';
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const origin = new URL(url).origin;

const keys = Array.from({ length: 1000 }, () => privateKeyToAccount(generatePrivateKey()));
const oldAcct = keys[417], newAcct = privateKeyToAccount(generatePrivateKey()), outsider = privateKeyToAccount(generatePrivateKey());
const addrs = keys.map((k) => k.address.toLowerCase()).sort();
const root = await treeRoot(addrs);
const listBody = JSON.stringify({ v: 1, id: 'test-list', text: 'is one of 1,000 test keys', source: {}, size: addrs.length, root, addresses: addrs });
const sha = (s) => createHash('sha256').update(s).digest('hex');
const nodes = Buffer.from(await treeNodes(addrs));
const index = JSON.stringify({ v: 1, source: { chainId: 8453, factory: '0x' + '0'.repeat(40), firstBlock: 1, fixedBlock: 2 }, minSize: 1000,
  lists: [{ id: 'test-list', text: 'is one of 1,000 test keys', size: addrs.length, published: true, root, sha256: sha(listBody), nodesSha256: sha(nodes) }] });

const b = await chromium.launch();
const reqs = [];
// SA-newa11y (2026-12-24): the shared accessibility, contrast and layout audit on every state of these screens
const a11y = [];
const audit = (p, where) => sharedAudit(p, where, a11y);
async function device() {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await ctx.route('**/track/lists/index.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: index }));
  await ctx.route('**/track/lists/test-list.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: listBody }));
  await ctx.route('**/track/lists/test-list.nodes', (r) => r.fulfill({ status: 200, contentType: 'application/octet-stream', body: nodes }));
  await ctx.addInitScript((pin) => { try { localStorage.setItem('r0.trackTestPin', pin); } catch {} }, sha(index));
  ctx.on('request', (r) => reqs.push({ url: r.url(), body: r.postData() ?? '', headers: JSON.stringify(r.headers()) }));
  return ctx;
}

// the wallet in this browser: an EIP-1193 provider whose keys stay in this test (Node)
let current = oldAcct;
const ctx = await device();
await ctx.exposeBinding('__testSign', async (_s, msgHex) => current.signMessage({ message: { raw: msgHex } }));
await ctx.exposeBinding('__testAccount', async () => current.address);
await ctx.addInitScript(() => {
  globalThis.__r0WalletWaitMs = 1500; // NIGHT-2: a silent wallet gives the button back after 1.5 s here (60 s in use)
  window.__signs = 0;
  window.ethereum = { request: async ({ method, params }) => {
    if (method === 'eth_requestAccounts') return [await window.__testAccount()];
    if (method === 'personal_sign' && window.__fault === 'decline') throw Object.assign(new Error('User denied message signature.'), { code: 4001 });
    if (method === 'personal_sign' && window.__fault === 'silent') { window.__signs++; return new Promise(() => {}); }
    if (method === 'personal_sign') return window.__testSign(params[0]);
    throw new Error('unsupported ' + method);
  } };
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(url + '#/track');
await page.getByText('Test list on this computer only').waitFor({ timeout: 30_000 });
await page.getByRole('heading', { name: 'Prove a track record without showing the wallet' }).waitFor();
await audit(page, 'track start');
if (shots) await page.screenshot({ path: `${shots}/track-make.png`, fullPage: true });

// NIGHT-2: the wallet declines; then a wallet that never answers: one request only (a second tap does nothing), a line
// says where to look, and the wait ends with a plain sentence and the button back
const oldBtn = page.getByRole('button', { name: "Sign with this browser's wallet: old wallet" });
await page.evaluate(() => { window.__fault = 'decline'; });
await oldBtn.click();
await page.getByText('You declined in the wallet. Nothing was signed or sent.').waitFor();
await page.evaluate(() => { window.__fault = 'silent'; });
await oldBtn.click();
await page.getByText('Waiting for your wallet. Open the wallet app to sign or decline.').waitFor();
assert.ok(await oldBtn.isDisabled(), 'sign button open while the wallet is asked');
assert.equal(await page.getByText('You declined in the wallet').count(), 0, 'the old error stayed during a new request');
await page.getByText(/^The wallet has not answered for 3 seconds\. Open the wallet app/).waitFor({ timeout: 10_000 });
assert.equal(await page.evaluate(() => window.__signs), 1);
await oldBtn.and(page.locator(':enabled')).waitFor();
await page.evaluate(() => { window.__fault = ''; });

// an outsider wallet is refused before any proof
current = outsider;
await page.getByRole('button', { name: "Sign with this browser's wallet: old wallet" }).click();
await page.getByText('It is not in this list').waitFor({ timeout: 30_000 });
assert.equal(await page.getByRole('button', { name: 'Make the proof on this device' }).count(), 0);
await audit(page, 'track outsider');

// the old wallet signs; the page finds it in the list (on screen only)
current = oldAcct;
await page.getByRole('button', { name: "Sign with this browser's wallet: old wallet" }).click();
await page.getByText('It is in the list.').waitFor({ timeout: 30_000 });
await audit(page, 'track in list');
await page.getByLabel('New wallet address (shown on the card)').fill(newAcct.address.toLowerCase());
const t0 = Date.now();
await page.getByRole('button', { name: 'Make the proof on this device' }).click();
await page.getByText(/Proof made and checked on this device in/).waitFor({ timeout: 300_000 }).catch(async (e) => { console.log('page says:', await page.locator('.error, [role=alert]').allInnerTexts(), errors); throw e; });
const proveSecs = (Date.now() - t0) / 1000;
await audit(page, 'track proved');
current = newAcct;
await page.getByRole('button', { name: "Sign with this browser's wallet: new wallet" }).click();
await page.getByRole('button', { name: 'Make the track card' }).click();
const link = await page.locator('#track-link').inputValue();
assert.match(link, /\/#\/tc\/[A-Za-z0-9_-]+$/);
await audit(page, 'track made');
if (shots) await page.screenshot({ path: `${shots}/track-made.png`, fullPage: true });

// a fresh phone checks the card
const ctx2 = await device();
const p2 = await ctx2.newPage();
await p2.goto(link);
await p2.getByRole('heading', { name: 'Checked on this device' }).waitFor({ timeout: 120_000 });
await p2.getByText(`The holder of ${newAcct.address.toLowerCase()} also controls one address that is one of 1,000 test keys.`).waitFor();
await audit(p2, 'track card');
if (shots) await p2.screenshot({ path: `${shots}/track-card.png`, fullPage: true });

// tampered cards do not check
const frag = link.split('#/tc/')[1];
const card = JSON.parse(Buffer.from(frag, 'base64url').toString());
const enc = (c) => `${url}#/tc/${Buffer.from(JSON.stringify(c)).toString('base64url')}`;
const p3 = await ctx2.newPage();
await p3.goto(enc({ ...card, wallet: outsider.address.toLowerCase() }));
await p3.getByRole('heading', { name: 'Does not check' }).waitFor({ timeout: 120_000 });
const pr = Buffer.from(card.proof, 'base64url'); pr[2000] ^= 1;
const p4 = await ctx2.newPage();
await p4.goto(enc({ ...card, proof: pr.toString('base64url') }));
await p4.getByRole('heading', { name: 'Does not check' }).waitFor({ timeout: 120_000 });
await audit(p4, 'track card changed');

// network: nothing about the old wallet, nothing off this origin
const oldAddr = oldAcct.address.toLowerCase().slice(2);
const sig = (await oldAcct.signMessage({ message: `r0 track record proof v1\nList: ${root}\n\nSign this only on app.r0.computer. The signature stays on your device: it is used to make a proof and is not sent anywhere.` })).slice(2);
const pub = (await recoverPublicKey({ hash: hashMessage({ raw: '0x00' }), signature: await oldAcct.signMessage({ message: { raw: '0x00' } }) })).slice(4);
const needles = [oldAddr, oldAcct.address.slice(2), sig.slice(0, 40), pub.slice(0, 40), pub.slice(64, 104)];
const wire = (r) => decodeURIComponent(r.url.split('#')[0]).toLowerCase() + '\n' + r.body.toLowerCase() + '\n' + r.headers.toLowerCase();
for (const r of reqs) {
  for (const n of needles) assert.ok(!wire(r).includes(n.toLowerCase()), `request carries old-wallet data: ${r.url.slice(0, 120)}`);
  if (!r.url.startsWith('data:') && !r.url.startsWith('blob:')) assert.equal(new URL(r.url).origin, origin, `request off this origin: ${r.url.slice(0, 120)}`);
}
// the page checks the prover file, then the proof worker fetches it itself: both must be in the record
assert.ok(reqs.filter((r) => r.url.includes('/track/bb/barretenberg.gzbin')).length >= 2, 'worker requests are recorded too');
assert.deepEqual(a11y, [], 'accessibility:\n' + a11y.join('\n'));
assert.deepEqual(errors, []);
await b.close();
console.log(`track: ok (${browserName}; proof + self-check ${proveSecs.toFixed(1)} s; ${reqs.length} requests, none with old-wallet data, all same-origin)`);
