// E2E (demo stack), LCARD v2: a creator starts from one box, uses, changes and asks for other AI suggestions (one change
// gets a warning and is kept), adds the last details, has the plan checked and locks it, signs for the token with the
// launch wallet and makes a card; a fresh phone (no account) opens it and sees per field what the AI suggested and what
// the creator chose, the warning not followed, and the plan against a simulated Base; also the compact view and the
// sample. Refused: someone else's token, a plan made after launch, a changed link. Phone width, and 1280 px once.
// The simulated Base node must be the demo gateway's Base RPC:
//   R0_RPC_BASE=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// Usage: node tests/browser/launchcard.mjs <appUrl> [shotsDir]
import { chromium } from './_browser.mjs';
import { audit as sharedAudit } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { encodeFunctionResult, decodeFunctionData, parseAbi } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';

const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const shots = process.argv[3];
if (shots) fs.mkdirSync(shots, { recursive: true });
const ABI = parseAbi([
  'function name() view returns (string)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)',
  'function totalSupply() view returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function owner() view returns (address)',
  'function admin() view returns (address)', 'function originalAdmin() view returns (address)', 'function imageUrl() view returns (string)',
  'function image() view returns (string)', 'function metadata() view returns (string)', 'function contractURI() view returns (string)',
  'function isValidSignature(bytes32,bytes) view returns (bytes4)',
]);
const creator = privateKeyToAccount(generatePrivateKey()), other = privateKeyToAccount(generatePrivateKey());
const W = creator.address.toLowerCase(), LOCK = '0x' + '2'.repeat(40);
const HONEST = '0x' + 'a1'.repeat(20), THEIRS = '0x' + 'b2'.repeat(20), OLD = '0x' + 'c3'.repeat(20);
const HEAD = 30_000_000, NOW0 = Math.floor(Date.now() / 1000), time = (b) => NOW0 + 3600 + 2 * (b - HEAD);
const E18 = 10n ** 18n;
const TOKENS = { [HONEST]: { born: HEAD - 100, deployer: W }, [THEIRS]: { born: HEAD - 100, deployer: other.address.toLowerCase() }, [OLD]: { born: HEAD - 1_000_000, deployer: W } };
const seenNode = [];
const res = (fn, v) => encodeFunctionResult({ abi: ABI, functionName: fn, result: v });
function answer({ method, params: p }) {
  seenNode.push(method);
  switch (method) {
    case 'eth_blockNumber': return '0x' + HEAD.toString(16);
    case 'eth_getBlockByNumber': return { number: p[0], timestamp: '0x' + time(Number(p[0])).toString(16) };
    case 'eth_getCode': { const t = TOKENS[p[0].toLowerCase()], b = p[1] === 'latest' ? HEAD : Number(p[1]); return t && b >= t.born ? '0x6080' : '0x'; }
    case 'eth_getLogs': { const t = TOKENS[p[0].address.toLowerCase()]; return t && Number(p[0].fromBlock) === t.born ? [{ transactionHash: '0x' + '0'.repeat(24) + p[0].address.toLowerCase().slice(2) }] : []; }
    case 'eth_getTransactionByHash': return { hash: p[0], from: TOKENS['0x' + p[0].slice(26)].deployer };
    case 'eth_call': {
      const { functionName, args } = decodeFunctionData({ abi: ABI, data: p[0].data });
      switch (functionName) {
        case 'name': return res('name', 'Tidewatch');
        case 'symbol': return res('symbol', 'TIDE');
        case 'decimals': return res('decimals', 18);
        case 'totalSupply': return res('totalSupply', 1_000_000n * E18);
        case 'balanceOf': return res('balanceOf', { [W]: 250_000n * E18, [LOCK]: 50_000n * E18 }[String(args[0]).toLowerCase()] ?? 0n);
        case 'imageUrl': return res('imageUrl', 'https://img.example/new.png'); // changed after launch
        case 'metadata': return res('metadata', JSON.stringify({ socialMediaUrls: [{ platform: 'web', url: 'https://harbor.example' }] }));
        default: return '0x';
      }
    }
    default: throw new Error('not allowed');
  }
}
const node = http.createServer((req, rq) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const j = JSON.parse(body), arr = Array.isArray(j) ? j : [j];
    const out = arr.map((c) => { try { return { jsonrpc: '2.0', id: c.id, result: answer(c) }; } catch (e) { return { jsonrpc: '2.0', id: c.id, error: { code: -32000, message: String(e.message) } }; } });
    rq.setHeader('content-type', 'application/json');
    rq.end(JSON.stringify(Array.isArray(j) ? out : out[0]));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [];
const xff = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const shot = async (p, name) => { if (shots) await p.screenshot({ path: `${shots}/${name}.png`, caret: 'initial', fullPage: true }); };
async function ctxOf(name) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, extraHTTPHeaders: { 'x-forwarded-for': xff() } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  return { ctx, p };
}

let cur;
// SA-newa11y (2026-12-24): the shared accessibility, contrast and layout audit on every step of these screens
const a11y = [];
const audit = (p, where) => sharedAudit(p, where, a11y);
const noSeal = async (p, where) => assert.doesNotMatch(await p.locator('body').innerText(), /\bseal/i, `no "seal" wording on ${where}`);
const noOverflow = async (p, where) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `no sideways scrolling on ${where}`);
const IDEA = 'A token for a small harbour town that funds its lighthouse museum.';
try {
  // 1. The creator opens #/launch: a finished sample card and one button
  const A = await ctxOf('creator');
  // NIGHT-2: a browser wallet on the creator's phone that can decline, stay silent or be on another account
  let walletAcct = creator, walletFault = '';
  await A.ctx.exposeBinding('__lcSign', async (_s, hex) => (walletFault === 'switched' ? other : walletAcct).signMessage({ message: { raw: hex } })); // NIGHT-43b: the account changes while the prompt is open
  await A.ctx.exposeBinding('__lcWallet', async () => ({ addr: walletAcct.address, fault: walletFault }));
  await A.ctx.addInitScript(() => {
    globalThis.__r0WalletWaitMs = 1500;
    window.ethereum = { request: async ({ method, params }) => {
      const w = await window.__lcWallet();
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [w.addr];
      if (method === 'personal_sign' && w.fault === 'decline') throw Object.assign(new Error('User rejected'), { code: 4001 });
      if (method === 'personal_sign' && w.fault === 'silent') return new Promise(() => {});
      if (method === 'personal_sign') return window.__lcSign(params[0]);
      throw Object.assign(new Error('unsupported ' + method), { code: 4200 });
    } };
  });
  cur = A.p;
  await A.p.goto(url);
  await A.p.getByText('Skip intro').click();
  await A.p.getByText('Start without a lock').click();
  await A.p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  // today's free credits are claimed by the chat screen at start (the launch page needs credits)
  await A.p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 });
  await A.p.evaluate(() => { location.hash = '#/launch'; });
  await A.p.locator('h1', { hasText: 'Launch card' }).waitFor();
  assert.equal(await A.p.locator('.drawer a[href="#/launch"], nav a[href="#/launch"]').count(), 0, 'not in any menu');
  await A.p.locator('.lcv .tag', { hasText: 'Sample' }).waitFor();
  await noSeal(A.p, 'the landing page'); await noOverflow(A.p, 'the landing page');
  await shot(A.p, 'lcard-1-start');
  await audit(A.p, 'launch start');
  await A.p.getByRole('button', { name: 'Plan a token' }).click();

  // 2. One box. An answer that says nothing is caught before the model.
  assert.equal(await A.p.locator('#lc-model').count(), 0, 'the model list sits behind "Change model"');
  await A.p.locator('#lc-idea').fill('00');
  await A.p.getByRole('button', { name: 'Suggest a plan' }).click();
  assert.match(await A.p.locator('.error').innerText(), /plain sentences/);
  await A.p.getByRole('button', { name: 'Change model' }).click();
  await A.p.locator('#lc-model').waitFor();
  await A.p.locator('#lc-idea').fill(IDEA);
  await A.p.getByRole('button', { name: 'Suggest a plan' }).click();
  await A.p.locator('.lc-tile').first().waitFor({ timeout: 60000 });
  assert.equal(await A.p.locator('.lc-tile').count(), 6);
  await shot(A.p, 'lcard-2-suggest');
  await audit(A.p, 'launch tiles');

  // 3. Tiles: another name, use the rest, raise the share (warned once, kept), refuse a picture idea that says nothing
  const tile = (h) => A.p.locator('.lc-tile').filter({ has: A.p.locator('h3', { hasText: new RegExp(`^${h}$`) }) });
  await tile('Name and ticker').getByRole('button', { name: 'Ask for another' }).click();
  await tile('Name and ticker').getByText('Tidewatch').waitFor({ timeout: 60000 });
  await tile('Name and ticker').locator('li', { hasText: 'Tidewatch' }).getByRole('button', { name: 'Use it' }).click();
  for (const h of ['Description', 'Picture idea', 'Lock', 'Fee split']) await tile(h).getByRole('button', { name: 'Use it' }).click();
  await tile('Picture idea').getByRole('button', { name: 'Change it' }).click();
  await A.p.locator('#lc-ed-picture').fill('-');
  await tile('Picture idea').getByRole('button', { name: 'Save' }).click();
  assert.match(await A.p.locator('.error').innerText(), /plain sentence/);
  await tile('Picture idea').getByRole('button', { name: 'Cancel' }).click();
  await tile('Creator share').getByRole('button', { name: 'Change it' }).click();
  await A.p.locator('#lc-ed-share').fill('30');
  await tile('Creator share').getByRole('button', { name: 'Save' }).click();
  await tile('Creator share').locator('.lc-warn').waitFor({ timeout: 60000 });
  assert.match(await tile('Creator share').locator('.lc-warn').innerText(), /30% share/);
  await shot(A.p, 'lcard-3-warning');
  await audit(A.p, 'launch warning');

  // 4. Last details, then the AI's check of the whole plan
  await A.p.getByRole('button', { name: 'Nothing promised' }).click();
  const fill = async (id, v) => { await A.p.locator(`#lc-${id}`).fill(v); await A.p.locator(`#lc-${id}`).blur(); };
  await fill('wallet', W); await fill('links', 'https://harbor.example'); await fill('image', 'ipfs://bafyharbor');
  await fill('shareAt', `${W}\n${LOCK}`); await fill('lockAt', LOCK);
  await A.p.getByRole('button', { name: 'Ask the AI to check it' }).click();
  await A.p.locator('.lc-points li').first().waitFor({ timeout: 60000 });
  assert.match(await A.p.locator('.lc-points').innerText(), /Large share, small lock/);
  await noSeal(A.p, 'the plan page'); await noOverflow(A.p, 'the plan page');
  await shot(A.p, 'lcard-4-check');
  await audit(A.p, 'launch check');

  // 5. Lock in this plan
  assert.match(await A.p.locator('.lc-lockin').innerText(), /gets a time on Base that nobody can change; the plan itself stays on your device/);
  await A.p.getByRole('button', { name: 'Lock in this plan' }).click();
  await A.p.locator('h2', { hasText: 'Locked' }).waitFor({ timeout: 60000 });
  assert.equal(await tile('Creator share').getByRole('button', { name: 'Change it' }).count(), 0, 'a locked plan cannot be edited');
  await A.p.reload();
  await A.p.locator('h2', { hasText: 'Locked' }).waitFor({ timeout: 30000 });
  await noSeal(A.p, 'the locked plan');
  await shot(A.p, 'lcard-5-locked');
  await audit(A.p, 'launch locked');

  // 6. Someone else's token, another wallet's signature, a token older than the plan, then the honest token
  const signFor = async (token, who = creator) => {
    await A.p.locator('#lc-token').fill(token);
    const msg = await A.p.locator('.lc-msg').innerText();
    assert.match(msg, new RegExp(`Token: ${token} on Base`));
    await A.p.locator('#lc-sig').fill(await who.signMessage({ message: msg }));
    await A.p.getByRole('button', { name: 'Check and make the launch card' }).click();
  };
  // NIGHT-2: the browser wallet: another account, a refusal, no answer; each said under the button, then it signs
  await A.p.locator('#lc-token').fill(HONEST);
  const signBtn = A.p.getByRole('button', { name: "Sign with this browser's wallet" });
  const under = A.p.locator('.lc-sign .error[role=alert]');
  walletAcct = other;
  await signBtn.click();
  await under.filter({ hasText: new RegExp(`^This browser's wallet is ${other.address.toLowerCase()}, not the plan's launch wallet .* Switch accounts in the wallet, or sign in the launch wallet's app and paste the signature\\.$`) }).waitFor();
  walletAcct = creator; walletFault = 'decline';
  await signBtn.click();
  await under.filter({ hasText: 'You declined in the wallet. Nothing was signed or sent.' }).waitFor();
  walletFault = 'silent';
  await signBtn.click();
  await A.p.locator('.lc-sign').getByText('Waiting for your wallet. Open the wallet app to sign or decline.').waitFor();
  assert.ok(await signBtn.isDisabled(), 'sign button open while the wallet is asked');
  await under.filter({ hasText: /^The wallet has not answered for 3 seconds\./ }).waitFor({ timeout: 10000 });
  // NIGHT-43b: the wallet answers with the launch wallet, then signs with another account: said at once, nothing kept
  walletFault = 'switched';
  await signBtn.click();
  await under.filter({ hasText: `The wallet signed with ${other.address.toLowerCase()}, not the plan's launch wallet ${creator.address.toLowerCase()}. Nothing was sent. Switch to ${creator.address.toLowerCase()} in the wallet, then tap Sign again.` }).waitFor({ timeout: 30000 });
  assert.equal(await A.p.locator('#lc-sig').inputValue(), '', 'a signature from another account was kept');
  walletFault = '';
  await signBtn.click();
  await A.p.waitForFunction(() => /^0x[0-9a-f]{130}$/i.test(document.querySelector('#lc-sig')?.value ?? ''));
  assert.equal(await under.count(), 0, 'an old wallet error stayed after signing');
  await shot(A.p, 'lcard-6-wallet');
  await signFor(THEIRS);
  await A.p.locator('.lc-make .error').waitFor({ timeout: 60000 });
  assert.match(await A.p.locator('.lc-make .error').innerText(), /someone else's token/);
  await signFor(HONEST, other);
  await A.p.locator('.lc-make .error').filter({ hasText: new RegExp(`not from the plan's wallet\\. Sign the message above again with ${creator.address.toLowerCase()}, or paste a signature from it\\.$`) }).waitFor({ timeout: 60000 });
  await signFor(OLD);
  await A.p.locator('.lc-make .error').filter({ hasText: /made after launch/ }).waitFor({ timeout: 60000 });
  await signFor(HONEST);
  await A.p.locator('#lc-link').waitFor({ timeout: 60000 });
  const link = await A.p.locator('#lc-link').inputValue();
  await audit(A.p, 'launch made');
  assert.match(link, /\/#\/lc\/[A-Za-z0-9_-]+$/);
  const [pic] = await Promise.all([A.p.waitForEvent('download'), A.p.getByRole('button', { name: 'Save as picture' }).click()]);
  assert.match(pic.suggestedFilename(), /^r0-launch-card-tide\.png$/);

  // 7. A fresh phone opens the card: no account, no vault
  const B = await ctxOf('viewer');
  cur = B.p;
  const direct = [];
  B.p.on('request', (q) => { if (!q.url().startsWith(new URL(url).origin)) direct.push(q.url()); });
  await B.p.goto(link);
  await B.p.locator('.lcv, .share-verdict').first().waitFor({ timeout: 60000 });
  await B.p.locator('.lcv').waitFor({ timeout: 60000 });
  const ok = await B.p.locator('.lc-ok, .share-verdict').first().innerText();
  assert.match(ok, /Checked on this device|Partly checked/, ok);
  const card = B.p.locator('.lcv');
  const text = await card.innerText();
  assert.match(text, /Tidewatch \$TIDE/);
  assert.match(text, /AI suggested: 5% of the supply/);
  assert.match(text, /Creator chose: 30% of the supply/);
  assert.match(text, /AI warned: A 30% share .* The creator kept this\./);
  assert.match(text, /1 AI warning not followed/);
  assert.match(text, /AI suggested, creator kept: A community token/);
  assert.match(text, /Planned .* UTC with /);
  assert.match(text, /Told buyers: nothing promised/);
  assert.doesNotMatch(await B.p.locator('body').innerText(), /small harbour town/, 'the idea is never shown');
  const chip = async (label) => card.locator('.lcv-row').filter({ has: B.p.locator('.lcv-label', { hasText: new RegExp(`^${label}$`) }) }).locator('.lcv-state').innerText();
  assert.equal(await chip('Name and ticker'), 'kept');
  assert.equal(await card.locator('.lcv-row', { hasText: 'Picture idea' }).locator('.lcv-state').count(), 0, 'the idea is not compared with the chain');
  assert.equal(await chip('Picture address'), 'changed');
  assert.equal(await chip('Links'), 'kept');
  assert.equal(await chip('Creator share'), 'kept');
  assert.equal(await chip('Lock'), 'kept');
  assert.equal(await chip('Fee split'), 'unknown');
  await card.locator('.lcv-more > summary').click();
  assert.match(await card.innerText(), /The AI's last check before the plan was locked[\s\S]*Large share, small lock/);
  assert.match(await card.innerText(), /not whether the token is good/);
  assert.doesNotMatch(await B.p.locator('body').innerText(), /\bsafe token\b|\bscore:|\bbuy\b|\bseal/i);
  assert.equal(await B.p.locator('.launch-card a[href^="https://harbor"], .launch-card img').count(), 0, 'creator links are text, pictures never load');
  assert.ok(await B.p.evaluate(() => document.querySelector('.lcv').getBoundingClientRect().width <= 362), 'the card is about 360 px wide');
  await noOverflow(B.p, 'the card page');
  await shot(B.p, 'lcard-6-card');
  await audit(B.p, 'card 390');

  // 8. The compact view for a token page, and the sample
  const E = await ctxOf('embed');
  cur = E.p;
  await E.p.goto(link.replace('#/lc/', '#/lc/~'));
  await E.p.locator('.lc-embed .lcv').waitFor({ timeout: 60000 });
  assert.equal(await E.p.locator('.share-top').count(), 0, 'nothing around the card');
  await shot(E.p, 'lcard-7-embed');
  await audit(E.p, 'card embed');
  await E.p.goto(new URL('#/lc/sample', url).href);
  await E.p.reload();
  await E.p.locator('.lcv .tag', { hasText: 'Sample' }).waitFor({ timeout: 30000 });
  assert.match(await E.p.locator('.callout').innerText(), /invented token/);
  await E.p.getByRole('link', { name: 'Plan a token' }).waitFor();
  await audit(E.p, 'sample card');

  // 9. A changed link: nothing of the plan is shown
  const C = await ctxOf('tampered');
  const i = link.length - 40, bad = link.slice(0, i) + (link[i] === 'A' ? 'B' : 'A') + link.slice(i + 1);
  await C.p.goto(bad);
  await C.p.locator('.share-verdict h2').waitFor({ timeout: 60000 });
  assert.match(await C.p.locator('.share-verdict h2').innerText(), /Not verified/);
  assert.equal(await C.p.locator('.lcv').count(), 0, 'no plan drawn');
  await audit(C.p, 'changed card');

  // 10. Desktop width
  const D = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const dp = await D.newPage();
  cur = dp;
  await dp.goto(link);
  await dp.locator('.lcv').waitFor({ timeout: 60000 });
  await noOverflow(dp, 'the card page at 1280 px');
  await shot(dp, 'lcard-8-card-1280');
  await audit(dp, 'card 1280');

  assert.ok(seenNode.includes('eth_getCode'), 'the simulated Base node was read');
  assert.deepEqual(direct, [], 'the viewer talks only to the app origin (chain reads go through the relay)');
  assert.deepEqual(a11y, [], 'accessibility:\n' + a11y.join('\n'));
  assert.deepEqual(errors, [], errors.join('\n'));
  console.log('launchcard: ok');
} catch (e) {
  if (cur) console.error('PAGE:', (await cur.locator('body').innerText().catch(() => '')).slice(0, 3000), '\nERRORS:', errors.join('\n'));
  throw e;
} finally {
  await b.close();
  node.close();
}
