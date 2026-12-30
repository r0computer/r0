// E2E (demo stack): W-suite A4 approvals view. The device reads, through the r0 relay only, the approvals an address
// gave (recent Approval logs plus the usual routers and Permit2), checks each contract spender's published source, and
// lists them on screen. An unlimited USDC approval to a plain address must show a flag. Nothing is signed or sent.
// The demo gateway must point at this test's fake node and source registry:
//   R0_RPC_BASE=http://127.0.0.1:18545 R0_RPC_ETHEREUM=http://127.0.0.1:18545/eth R0_SOURCE_REGISTRY=http://127.0.0.1:18545/src bash scripts/demo-stack.sh start
// Usage: node tests/browser/approvals.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { tool, walletRow } from './_look.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { toEventSelector } from 'viem';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-approvals';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const ME = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const ROUTER = '0x' + 'aa'.repeat(20), PHISH = '0x' + 'bb'.repeat(20);
const LOOK = '0xaaaa' + 'f'.repeat(32) + 'aaaa'; // NIGHT-2ah: a look-alike of ROUTER, put in the history by a 0 USDC transfer
const APPROVAL = toEventSelector('Approval(address,address,uint256)'), TRANSFER = toEventSelector('Transfer(address,address,uint256)');
const pad = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const MAX = '0x' + 'f'.repeat(64), ZERO = '0x' + '0'.repeat(64);
const HEAD = 30_000_000;
const methods = new Set(), sourceAsked = [];
const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/src/')) { sourceAsked.push(req.url); res.end(JSON.stringify({ match: 'exact_match' })); return; }
    const eth = req.url === '/eth';
    const calls = JSON.parse(b);
    res.end(JSON.stringify(calls.map((c) => {
      methods.add(c.method);
      const ok = (result) => ({ jsonrpc: '2.0', id: c.id, result });
      const p = c.params;
      switch (c.method) {
        case 'eth_blockNumber': return ok('0x' + HEAD.toString(16));
        case 'eth_getBalance': return ok('0x0');
        case 'eth_getTransactionCount': return ok('0x5');
        case 'eth_getBlockByNumber': return ok({ number: p[0], timestamp: '0x' + (Math.floor(Date.now() / 1000) - 10 * 86400).toString(16) });
        case 'eth_getCode': return ok(!eth && p[0].toLowerCase() === ROUTER ? '0x6080' : '0x');
        case 'eth_getLogs': {
          const f = p[0];
          if (eth || f.toBlock !== '0x' + HEAD.toString(16) || f.topics[1] !== pad(ME)) return ok([]);
          if (f.topics[0] === APPROVAL) return ok([
            { address: USDC, blockNumber: '0x10', topics: [APPROVAL, pad(ME), pad(PHISH)], data: MAX },
            { address: USDC, blockNumber: '0x11', topics: [APPROVAL, pad(ME), pad(ROUTER)], data: MAX },
          ]);
          if (f.topics[0] === TRANSFER) return ok([{ address: USDC, blockNumber: '0x' + (HEAD - 100).toString(16), transactionHash: '0x' + '12'.repeat(32), logIndex: '0x0', topics: [TRANSFER, pad(ME), pad(ROUTER)], data: '0x' + (3_000_000).toString(16) },
            { address: USDC, blockNumber: '0x' + (HEAD - 50).toString(16), transactionHash: '0x' + '13'.repeat(32), logIndex: '0x0', topics: [TRANSFER, pad(ME), pad(LOOK)], data: '0x0' }]);
          return ok([]);
        }
        case 'eth_call': {
          const { to, data } = p[0];
          if (data.startsWith('0x70a08231')) return ok(ZERO);
          if (data.startsWith('0xdd62ed3e') && !eth && to.toLowerCase() === USDC) {
            const sp = '0x' + data.slice(-40);
            return ok(sp === PHISH ? MAX : sp === ROUTER ? '0x' + (2_000_000).toString(16) : ZERO);
          }
          return ok(data.startsWith('0xdd62ed3e') ? ZERO : '0x');
        }
      }
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected' } };
    })));
  });
}).listen(18545, '127.0.0.1');

const b = await chromium.launch();
const errors = [], direct = [];
const r = {};
try {
  for (const [name, viewport, touch] of [['desktop', { width: 1280, height: 820 }, false], ['mobile', { width: 390, height: 844 }, true]]) {
    const ctx = await b.newContext({ viewport, hasTouch: touch, extraHTTPHeaders: { 'x-forwarded-for': ip() } });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    p.on('request', (q) => { if (q.url().includes(':18545') || q.url().includes('/chain/') || q.url().includes('sourcify')) direct.push(q.url()); });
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
    const result = p.locator('.tx-result');
    await result.waitFor({ timeout: 60000 });
    const t = await result.innerText();
    assert.match(t, /approvals · 2 active · \d+ flags?/);
    assert.match(t, new RegExp(`unlimited USDC on Base to ${PHISH}[^\\n]*plain address`, 'i'));
    assert.match(t, new RegExp(`2 USDC on Base to ${ROUTER}[^\\n]*source published`, 'i'));
    assert.match(t, /Check[\s\S]*0xbbbb/);
    // NIGHT-2ah: the 0 USDC transfer to a look-alike of an address this account paid is flagged on screen, both in full
    assert.match(t, new RegExp(`transfers of 0 USDC with ${LOOK}[^\\n]*address poisoning`, 'i'));
    assert.match(t, new RegExp(`(${LOOK} and ${ROUTER}|${ROUTER} and ${LOOK}) look alike`, 'i'));
    // NIGHT-2ai: NFT approve-all permissions are not searched, and the sheet says so
    await sheet.getByText(/^NFT permissions \(approve all, .*not checked/).waitFor();
    // W-suite B1 is off unless the gateway says walletActions: no Revoke button, the "soon" line stays
    assert.equal(await p.getByRole('button', { name: /^Revoke/ }).count(), 0, 'Revoke shown while switched off');
    await p.getByText('Revoke: soon.').waitFor();
    assert.equal(await sheet.getByRole('button', { name: 'Send', exact: true }).count(), 0, 'Send tab shown while switched off');
    assert.equal(await p.getByText('Something outside r0 changed').count(), 0, 'page watch warning');
    await p.screenshot({ path: `${out}/a4-approvals-${name}.png`, caret: 'initial' });
    await auditOrThrow(p, `approvals result ${name}`, { dialog: '[role=dialog]' });
    await p.getByRole('button', { name: 'Attach and ask the model' }).click();
    await sheet.waitFor({ state: 'detached', timeout: 10000 });
    await p.locator('.doc-chip').getByText(/approvals 0xd8dA/).waitFor();
    await auditOrThrow(p, `approvals attached ${name}`);
    assert.match(await p.locator('textarea').inputValue(), /^Explain these approvals/);
    await p.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    await p.keyboard.press('Control+Enter');
    await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
    assert.match(await p.locator('.msg.assistant').last().innerText(), /and an attached document/);
    r[name] = 'ok';
    await ctx.close();
  }
  for (const m of methods) assert.ok(['eth_blockNumber', 'eth_getBalance', 'eth_getTransactionCount', 'eth_getBlockByNumber', 'eth_getCode', 'eth_getLogs', 'eth_call'].includes(m), m);
  assert.ok(sourceAsked.length >= 1 && sourceAsked.every((u) => u.startsWith('/src/v2/contract/8453/')), JSON.stringify(sourceAsked));
  assert.deepEqual(direct, [], 'the browser called a node, the registry or the chain routes directly');
  assert.deepEqual(errors.filter((e) => !/favicon/.test(e)), []);
  console.log(JSON.stringify({ ok: true, ...r }));
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); node.close(); }
