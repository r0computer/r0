// E2E (demo stack), LCARD: a creator plans a token on #/launch (two reviews, then sealed), signs for the token with the
// launch wallet and makes a card; a fresh phone (no account) opens it and sees the plan, the reviews, the changes and
// the plan against a simulated Base. Refused: someone else's token, a plan made after launch, a changed link.
// The simulated Base node must be the demo gateway's Base RPC:
//   R0_RPC_BASE=http://127.0.0.1:18545 bash scripts/demo-stack.sh start
// Usage: node tests/browser/launchcard.mjs <appUrl> [shotsDir]
import { chromium } from './_browser.mjs';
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
        case 'name': return res('name', 'Harbor Light');
        case 'symbol': return res('symbol', 'HARB');
        case 'decimals': return res('decimals', 18);
        case 'totalSupply': return res('totalSupply', 1_000_000n * E18);
        case 'balanceOf': return res('balanceOf', { [W]: 20_000n * E18, [LOCK]: 80_000n * E18 }[String(args[0]).toLowerCase()] ?? 0n);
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
try {
  // 1. The creator plans on #/launch
  const A = await ctxOf('creator');
  cur = A.p;
  await A.p.goto(url);
  await A.p.getByText('Skip intro').click();
  await A.p.getByText('Device key only').click();
  await A.p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
  // today's free credits are claimed by the chat screen at start (the launch page needs credits)
  await A.p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 });
  await A.p.evaluate(() => { location.hash = '#/launch'; });
  await A.p.locator('h1', { hasText: 'Launch card' }).waitFor();
  assert.equal(await A.p.locator('.drawer a[href="#/launch"], nav a[href="#/launch"]').count(), 0, 'not in any menu');
  const fill = async (id, v) => A.p.locator(`#lc-${id}`).fill(v);
  await fill('wallet', W); await fill('name', 'Harbor Light'); await fill('ticker', 'HARB');
  await fill('image', 'ipfs://bafyharbor'); await fill('links', 'https://harbor.example'); await fill('supply', '1000000');
  await fill('share', '10'); await fill('shareAt', `${W}\n${LOCK}`);
  await fill('lockPct', '8'); await fill('lockUntil', '2099-06-30'); await fill('lockAt', LOCK);
  await fill('fees', 'Half of the fees fund community grants.'); await fill('promises', 'The price will go up.');
  await fill('q', 'Is the lock long enough?');
  // a hostile name is refused before anything is sent
  await fill('name', 'Harbor\u202eLight');
  await A.p.getByRole('button', { name: 'Ask the AI to review' }).click();
  assert.match(await A.p.locator('.error').innerText(), /name/i);
  await fill('name', 'Harbor Light');
  await A.p.getByRole('button', { name: 'Ask the AI to review' }).click();
  await A.p.locator('.lc-round').first().waitFor({ timeout: 60000 });
  assert.match(await A.p.locator('.lc-round').first().innerText(), /You asked: Is the lock long enough\?/);
  await shot(A.p, 'lcard-plan');
  await fill('promises', 'A monthly update on the grants wallet.');
  await A.p.getByRole('button', { name: 'Ask the AI to review' }).click();
  await A.p.waitForFunction(() => document.querySelectorAll('.lc-round').length === 2, null, { timeout: 60000 });
  await A.p.getByRole('button', { name: 'Seal the final plan' }).click();
  await A.p.locator('h2', { hasText: 'Sealed' }).waitFor({ timeout: 60000 });
  assert.equal(await A.p.locator('#lc-name').isDisabled(), true, 'a sealed plan cannot be edited');
  // the plan survives a reload (kept in the vault)
  await A.p.reload();
  await A.p.locator('.badge, h1').first().waitFor({ timeout: 30000 });
  await A.p.locator('h2', { hasText: 'Sealed' }).waitFor({ timeout: 30000 });

  // 2. Someone else's token: the plan's wallet did not deploy it and is not its admin
  const signFor = async (token, who = creator) => {
    await A.p.locator('#lc-token').fill(token);
    const msg = await A.p.locator('.lc-msg').innerText();
    assert.match(msg, new RegExp(`Token: ${token} on Base`));
    await A.p.locator('#lc-sig').fill(await who.signMessage({ message: msg }));
    await A.p.getByRole('button', { name: 'Check and make the launch card' }).click();
  };
  await signFor(THEIRS);
  await A.p.locator('.lc-make .error').waitFor({ timeout: 60000 });
  assert.match(await A.p.locator('.lc-make .error').innerText(), /someone else's token/);
  // a signature from another wallet
  await signFor(HONEST, other);
  await A.p.locator('.lc-make .error').filter({ hasText: /not from the plan's wallet/ }).waitFor({ timeout: 60000 });
  // a token older than the plan
  await signFor(OLD);
  await A.p.locator('.lc-make .error').filter({ hasText: /made after launch/ }).waitFor({ timeout: 60000 });
  // the honest token
  await signFor(HONEST);
  await A.p.locator('#lc-link').waitFor({ timeout: 60000 });
  const link = await A.p.locator('#lc-link').inputValue();
  assert.match(link, /\/#\/lc\/[A-Za-z0-9_-]+$/);

  // 3. A fresh phone opens the card: no account, no vault
  const B = await ctxOf('viewer');
  cur = B.p;
  const direct = [];
  B.p.on('request', (q) => { if (!q.url().startsWith(new URL(url).origin)) direct.push(q.url()); });
  await B.p.goto(link);
  await B.p.locator('.share-verdict h2').waitFor({ timeout: 60000 });
  const verdict = await B.p.locator('.share-verdict').innerText();
  assert.match(verdict, /Checked on this device|Partly checked/, verdict);
  const body = await B.p.locator('.launch-card').innerText();
  assert.match(body, /Harbor Light \$HARB/);
  assert.match(body, /Plan sealed .* \(time signed by r0\)/);
  assert.match(body, /Token created/);
  const state = async (label) => B.p.locator('.lc-line').filter({ has: B.p.locator('.lc-line-head b', { hasText: new RegExp(`^${label}$`) }) }).locator('.lc-state').innerText();
  assert.equal(await state('Name'), 'as planned');
  assert.equal(await state('Picture'), 'changed');
  assert.equal(await state('Links'), 'as planned');
  assert.equal(await state('Creator share'), 'as planned');
  assert.equal(await state('Lock'), 'as planned');
  assert.equal(await state('Fee use'), 'unknown');
  assert.equal(await B.p.locator('.lc-round').count(), 2, 'both reviews shown');
  assert.match(await B.p.locator('.lc-changes').innerText(), /promises/);
  assert.match(body, /not whether the token is good/);
  assert.doesNotMatch(body, /\bsafe token\b|\bscore:|\bbuy\b/i);
  assert.equal(await B.p.locator('.launch-card a[href^="https://harbor"], .launch-card img').count(), 0, 'creator links are text, pictures never load');
  assert.deepEqual(direct, [], 'the viewer talks only to the app origin (chain reads go through the relay)');
  await shot(B.p, 'lcard-card');

  // 4. A changed link: nothing of the plan is shown
  const C = await ctxOf('tampered');
  const i = link.length - 40, bad = link.slice(0, i) + (link[i] === 'A' ? 'B' : 'A') + link.slice(i + 1);
  await C.p.goto(bad);
  await C.p.locator('.share-verdict h2').waitFor({ timeout: 60000 });
  assert.match(await C.p.locator('.share-verdict h2').innerText(), /Not verified/);
  assert.equal(await C.p.locator('.lc-plan').count(), 0, 'no plan drawn');
  assert.ok(seenNode.includes('eth_getCode'), 'the simulated Base node was read');
  assert.deepEqual(errors, [], errors.join('\n'));
  console.log('launchcard: ok');
} catch (e) {
  if (cur) console.error('PAGE:', (await cur.locator('body').innerText().catch(() => '')).slice(0, 3000), '\nERRORS:', errors.join('\n'));
  throw e;
} finally {
  await b.close();
  node.close();
}
