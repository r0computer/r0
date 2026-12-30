// E2E (demo stack started with R0_REMOTE_MCP=1): M1b. An assistant (played by this script) registers and starts OAuth;
// the browser lands on the r0 app's consent page, which names the assistant, says that checks run on r0's server, and
// moves 3 credits; the assistant gets its token and asks r0_chat; Settings > Connected assistants shows the connection,
// takes credits back and disconnects. Also: decline, and a stale request. The connection's secret never reaches plain
// storage. Usage: node tests/browser/remotemcp.mjs <appUrl> <gatewayUrl> <outDir> [shotsDir]
import { chromium } from './_browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { acctItem, acctCredits, waitCredits } from './_acct.mjs';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const gw = (process.argv[3] ?? 'http://127.0.0.1:18787').replace(/\/$/, '');
const out = process.argv[4] ?? '/tmp/r0-remotemcp';
const shots = process.argv[5];
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const REDIRECT = 'https://assistant.example.com/oauth/callback';
const LABEL = "Checks run on r0's server.";
const errors = [];

// --- the assistant's server side ---
const post = async (path, body, form) => {
  const r = await fetch(gw + path, { method: 'POST', headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' }, body: form ? new URLSearchParams(body).toString() : JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const reg = await post('/oauth/register', { client_name: 'Example Assistant', redirect_uris: [REDIRECT] });
assert.equal(reg.status, 201, 'registration');
async function start() {
  const verifier = crypto.randomBytes(40).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const r = await fetch(gw + '/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: gw + '/mcp' }), { redirect: 'manual' });
  assert.equal(r.status, 302, 'authorize redirects to the app');
  const loc = r.headers.get('location');
  assert.ok(loc.includes('#/connect/'), loc);
  return { verifier, loc };
}

const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
const p = await ctx.newPage();
p.setDefaultTimeout(10000);
p.on('pageerror', (e) => errors.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('dialog', (d) => (d.type() === 'prompt' ? d.accept('2') : d.accept()));
let landed = '';
await ctx.route('https://assistant.example.com/**', (r) => { landed = r.request().url(); return r.fulfill({ status: 200, contentType: 'text/html', body: '<p>back at the assistant</p>' }); });
await p.goto(url);
await p.getByText('Skip intro').click();
await p.getByText('Start without a lock').click();
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await p.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('r0-free-')), null, { timeout: 30000 });

// 1. consent page: approve with 3 credits
const a = await start();
await p.goto(a.loc.replace(/^http:\/\/[^/]+\//, url));
await p.getByRole('heading', { name: 'Connect an assistant' }).waitFor();
await p.locator('.connect-client', { hasText: 'Example Assistant' }).waitFor();
assert.ok((await p.locator('.connect-page').innerText()).includes(LABEL), 'label on the consent page');
assert.ok((await p.locator('.connect-page').innerText()).includes('assistant.example.com'), 'redirect host shown');
await p.getByLabel('Credits to move').fill('3');
if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.screenshot({ path: `${shots}/m1b-connect-390.png`, caret: 'initial', fullPage: true }); }
await p.screenshot({ path: `${out}/connect.png`, caret: 'initial' });
await p.getByRole('button', { name: 'Connect with 3 credits' }).click();
await p.waitForURL(/assistant\.example\.com/);
const back = new URL(landed);
assert.equal(back.searchParams.get('state'), 'xyz');
const tok = await post('/oauth/token', { grant_type: 'authorization_code', code: back.searchParams.get('code'), client_id: reg.json.client_id, redirect_uri: REDIRECT, code_verifier: a.verifier }, true);
assert.equal(tok.status, 200, 'token exchange');

// 2. the assistant asks a question through r0's server
const mcp = async (id, method, params) => (await fetch(gw + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.json.access_token}` }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) })).json();
const ans = await mcp(1, 'tools/call', { name: 'r0_chat', arguments: { question: 'Say hello' } });
assert.ok(!ans.result.isError, JSON.stringify(ans).slice(0, 300));
assert.ok(ans.result.structuredContent.receipt, 'receipt');

// 3. Settings > Connected assistants
await p.goto(url);
await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
await waitCredits(p, { min: 1 });
const before = await acctCredits(p);
await acctItem(p, 'Settings');
await p.getByRole('button', { name: 'Manage connected assistants' }).click();
const sh = p.getByRole('dialog', { name: 'Connected assistants' });
await sh.getByText('2 credits left · 1 message').waitFor();
assert.ok((await sh.innerText()).includes(LABEL), 'label in the sheet');
if (shots) await p.screenshot({ path: `${shots}/m1b-connections-390.png`, caret: 'initial' });
await sh.getByRole('button', { name: 'Add credits to Example Assistant' }).click(); // the prompt answers 2
await sh.getByText('4 credits left · 1 message').waitFor();
await sh.getByRole('button', { name: 'Take credits back from Example Assistant' }).click();
await sh.getByText('4 credits came back to this device.').waitFor();
await sh.getByText('0 credits left · 1 message').waitFor();
await sh.getByRole('button', { name: 'Disconnect Example Assistant' }).click();
await sh.getByText('No assistant is connected.').waitFor();
await p.keyboard.press('Escape');
await waitCredits(p, { eq: before + 2 }, 10000); // 4 came back, 2 of them had been added from here
const gone = await fetch(gw + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.json.access_token}` }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
assert.equal(gone.status, 401, 'disconnected: token refused');

// 4. decline, then the same request again
const d = await start();
await p.goto(d.loc.replace(/^http:\/\/[^/]+\//, url));
await p.locator('.connect-client', { hasText: 'Example Assistant' }).waitFor();
await p.getByRole('button', { name: 'Decline' }).click();
await p.waitForURL(/assistant\.example\.com/);
assert.equal(new URL(landed).searchParams.get('error'), 'access_denied');
await p.goto(d.loc.replace(/^http:\/\/[^/]+\//, url));
await p.getByText('expired or was already answered').waitFor();

// 5. nothing about the connection in plain storage
const plain = await p.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
assert.ok(!/r0g_/.test(plain), 'connection id not in plain storage');

await b.close();
const bad = errors.filter((e) => !/Failed to load resource/.test(e));
assert.deepEqual(bad, [], 'page errors');
console.log('remotemcp: OK');
