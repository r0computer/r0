// E2E (demo stack), W-suite B1: revoke an approval from the approvals view with a browser wallet, on desktop and a
// 390 px phone. Switched off in production; this stack turns it on:
//   R0_WALLET_ACTIONS=1 R0_RPC_BASE=http://127.0.0.1:18545 R0_RPC_ETHEREUM=http://127.0.0.1:18545/eth R0_SOURCE_REGISTRY=http://127.0.0.1:18545/src bash scripts/demo-stack.sh start
// Checks: a wallet on another account is stopped ("Nothing was sent", no transaction asked); a decline says so and the
// button comes back; a signed revoke is exactly approve(spender, 0) on USDC on Base from the checked address, the
// device reads the receipt and the allowance back through the relay, and the row turns to "no longer active".
// Usage: node tests/browser/revoke.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { tool, walletRow } from './_look.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { toEventSelector } from 'viem';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-revoke';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const ME = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', OTHER = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const PHISH = '0x' + 'bb'.repeat(20);
const APPROVAL = toEventSelector('Approval(address,address,uint256)');
const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const MAX = '0x' + 'f'.repeat(64), ZERO = '0x' + '0'.repeat(64);
const HEAD = 30_000_000;
const REVOKE = '0x095ea7b3' + pad(PHISH).slice(2) + '0'.repeat(64);
let allowance = MAX; const sims = []; let receipts = 0;
const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/src/')) { res.end(JSON.stringify({ match: 'exact_match' })); return; }
    const eth = req.url === '/eth';
    res.end(JSON.stringify(JSON.parse(b).map((c) => {
      const ok = (result) => ({ jsonrpc: '2.0', id: c.id, result });
      const p = c.params;
      switch (c.method) {
        case 'eth_blockNumber': return ok('0x' + HEAD.toString(16));
        case 'eth_getBalance': return ok('0x0');
        case 'eth_getTransactionCount': return ok('0x5');
        case 'eth_getBlockByNumber': return ok({ number: p[0], timestamp: '0x' + (Math.floor(Date.now() / 1000) - 10 * 86400).toString(16) });
        case 'eth_getCode': return ok('0x');
        case 'eth_getLogs': {
          const f = p[0];
          if (eth || f.toBlock !== '0x' + HEAD.toString(16) || f.topics[1] !== pad(ME) || f.topics[0] !== APPROVAL) return ok([]);
          return ok([{ address: USDC, blockNumber: '0x10', topics: [APPROVAL, pad(ME), pad(PHISH)], data: MAX }]);
        }
        case 'eth_call': {
          const { to, data } = p[0];
          if (data.startsWith('0xdd62ed3e') && !eth && to.toLowerCase() === USDC && data.endsWith(PHISH.slice(2))) return ok(allowance);
          return ok(ZERO);
        }
        case 'eth_simulateV1': {
          const call = p[0].blockStateCalls[0].calls[0]; sims.push(call);
          return ok([{ calls: [{ status: '0x1', returnData: '0x' + '0'.repeat(63) + '1', logs: [{ address: USDC, topics: [APPROVAL, pad(call.from), pad(PHISH)], data: ZERO }] }] }]);
        }
        case 'eth_getTransactionReceipt': receipts++; allowance = ZERO; return ok({ status: '0x1', transactionHash: p[0] });
      }
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected ' + c.method } };
    })));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [];
const r = {};
try {
  for (const [name, viewport, touch] of [['desktop', { width: 1280, height: 820 }, false], ['mobile', { width: 390, height: 844 }, true]]) {
    allowance = MAX; sims.length = 0;
    const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
    await ctx.addInitScript(([me]) => {
      globalThis.__r0WalletWaitMs = 3000;
      const W = window.__wallet = { calls: [], chain: '0x1', acct: me, f: {} };
      const code = (c, m) => Object.assign(new Error(m), { code: c });
      window.ethereum = { request: async ({ method, params }) => {
        W.calls.push({ method, params });
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [W.acct];
        if (method === 'eth_chainId') return W.chain;
        if (method === 'wallet_switchEthereumChain') { W.chain = params[0].chainId; return null; }
        if (method === 'eth_sendTransaction') { if (W.f.decline) throw code(4001, 'User denied transaction signature.'); return '0x' + 'ab'.repeat(32); }
        throw code(4200, 'unsupported ' + method);
      } };
    }, [ME]);
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(url);
    await p.getByText('Skip intro').click();
    await p.getByText('Start without a lock').click();
    await p.locator('.badge').filter({ hasText: /Demo mode|Verified/ }).waitFor({ timeout: 30000 });
    await tool(p, 'Wallet'); // APP-look: plus > Wallet
    const sheet = p.getByRole('dialog', { name: 'Wallet' });
    await sheet.waitFor();
    await walletRow(sheet, 'Approvals');
    await p.getByLabel('Address (Base and Ethereum)').fill(ME);
    await p.getByRole('button', { name: 'Check approvals' }).click();
    await p.locator('.tx-result').waitFor({ timeout: 60000 });
    assert.match(await p.locator('.tx-result').innerText(), new RegExp(`unlimited USDC on Base to ${PHISH}`, 'i'));
    const btn = p.getByRole('button', { name: `Revoke USDC on Base for ${PHISH}` });
    const sends = () => p.evaluate(() => window.__wallet.calls.filter((c) => c.method === 'eth_sendTransaction'));
    const row = p.locator('.ap-list li').first();

    // 1. another account in the wallet: stopped before anything is asked
    await p.evaluate((o) => { window.__wallet.acct = o; }, OTHER);
    await btn.click();
    await row.getByRole('alert').filter({ hasText: /belong to 0xd8dA.*Nothing was sent/ }).waitFor();
    assert.equal((await sends()).length, 0);
    assert.equal(sims.length, 0);

    // 2. declined in the wallet: says so, button back
    await p.evaluate((m) => { window.__wallet.acct = m; window.__wallet.f.decline = true; }, ME);
    await btn.click();
    await row.getByRole('alert').filter({ hasText: 'You declined in the wallet. Nothing was sent.' }).waitFor();
    assert.equal(await btn.isEnabled(), true);
    assert.equal(await p.evaluate(() => window.__wallet.chain), '0x2105', 'the wallet was put on Base');

    // 3. signed: exactly approve(spender, 0) on Base USDC from the checked address, then read back
    await p.evaluate(() => { window.__wallet.f.decline = false; });
    await btn.click();
    await row.getByRole('status').filter({ hasText: /Revoked on Base: the spender can no longer take your USDC/ }).waitFor({ timeout: 30000 });
    const tx = (await sends()).at(-1).params[0];
    assert.deepEqual(tx, { from: ME, to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', data: REVOKE, value: '0x0', chainId: '0x2105' });
    assert.ok(sims.length >= 2 && sims.every((s) => s.from === ME && s.data === REVOKE && s.to.toLowerCase() === USDC), JSON.stringify(sims));
    assert.ok(receipts >= 1);
    assert.match(await row.innerText(), /no longer active/);
    assert.equal(await btn.count(), 0, 'Revoke stays after it is done');
    assert.match(await p.locator('.tx-result').innerText(), /approvals · 0 active · 1 revoked just now[\s\S]*read before your revoke/);
    assert.equal(await p.getByText('Something outside r0 changed').count(), 0, 'page watch warning');
    await p.screenshot({ path: `${out}/b1-revoke-${name}.png`, caret: 'initial' });
    await auditOrThrow(p, `revoke done ${name}`, { dialog: '[role=dialog]' });
    // the report for the model says it was revoked
    await p.getByRole('button', { name: 'Attach and ask the model' }).click();
    await sheet.waitFor({ state: 'detached', timeout: 10000 });
    await p.locator('.doc-chip').getByText(/approvals 0xd8dA/).waitFor();
    r[name] = 'ok';
    await ctx.close();
  }
  assert.deepEqual(errors.filter((e) => !/favicon/.test(e)), []);
  console.log(JSON.stringify({ ok: true, ...r }));
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); node.close(); }
