// E2E (demo stack): W2 transaction explainer. The user pastes a signature request / transaction; the device decodes
// it, asks only through the r0 relay whether the addresses are contracts and whether their source is published, shows
// its own flags at once, and attaches the report so it reaches the (simulated) enclave inside the encrypted message.
// Refuses a bare 32-byte value (could be a private key) without reading anything. Never signs or sends.
// The demo gateway must point at this test's fake node and source registry:
//   R0_RPC_BASE=http://127.0.0.1:18545 R0_RPC_ETHEREUM=http://127.0.0.1:18545/eth R0_SOURCE_REGISTRY=http://127.0.0.1:18545/src bash scripts/demo-stack.sh start
// Usage: node tests/browser/txcheck.mjs <appUrl> <outDir>
import { chromium } from './_browser.mjs';
import { tool, walletRow } from './_look.mjs';
import { auditOrThrow } from './_audit.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { decodeFunctionData, encodeFunctionResult, namehash, parseAbi } from 'viem';
const url = process.argv[2] ?? 'http://127.0.0.1:14173/';
const out = process.argv[3] ?? '/tmp/r0-txcheck';
fs.mkdirSync(out, { recursive: true });
const ip = () => `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;
const ME = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const PHISH = '0x' + 'bb'.repeat(20);
const pad = (a) => a.slice(2).toLowerCase().padStart(64, '0');
const methods = new Set(), sourceAsked = [];
// W4: on the fake Base, the plain phishing address has a name that checks both ways. A name is not a safety signal:
// the Danger flag must stay.
const ABI = parseAbi(['function resolver(bytes32) view returns (address)', 'function name(bytes32) view returns (string)', 'function addr(bytes32) view returns (address)']);
const REG = '0xb94704422c2a1e396835a571837aa5ae53285a95', RES = '0x' + 'cc'.repeat(20), NAME = 'drainer.base.eth';
const REV = namehash(PHISH.slice(2) + '.80002105.reverse'), FWD = namehash(NAME);
function ens(to, data) {
  const d = decodeFunctionData({ abi: ABI, data });
  const node = d.args[0];
  if (d.functionName === 'resolver' && to.toLowerCase() === REG) return encodeFunctionResult({ abi: ABI, functionName: 'resolver', result: node === REV || node === FWD ? RES : '0x' + '00'.repeat(20) });
  if (d.functionName === 'name' && to.toLowerCase() === RES && node === REV) return encodeFunctionResult({ abi: ABI, functionName: 'name', result: NAME });
  if (d.functionName === 'addr' && to.toLowerCase() === RES && node === FWD) return encodeFunctionResult({ abi: ABI, functionName: 'addr', result: PHISH });
  return '0x';
}
let hits = 0, slow = 0;

const node = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    hits++;
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/src/')) { sourceAsked.push(req.url); res.end(JSON.stringify({ match: 'exact_match' })); return; }
    const calls = JSON.parse(b);
    setTimeout(() => res.end(JSON.stringify(calls.map((c) => {
      methods.add(c.method);
      if (c.method === 'eth_getCode') return { jsonrpc: '2.0', id: c.id, result: c.params[0].toLowerCase() === USDC.toLowerCase() ? '0x6080' : '0x' };
      // W-suite A1: the simulation of the approval shows the Approval event, as a real node does
      if (c.method === 'eth_simulateV1') return { jsonrpc: '2.0', id: c.id, result: [{ calls: [{ status: '0x1', returnData: '0x' + '0'.repeat(63) + '1', logs: [{ address: USDC, topics: ['0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925', '0x' + pad(ME), '0x' + pad(PHISH)], data: '0x' + 'f'.repeat(64) }] }] }] };
      if (c.method === 'eth_call') return { jsonrpc: '2.0', id: c.id, result: req.url === '/eth' ? '0x' : ens(c.params[0].to, c.params[0].data) };
      return { jsonrpc: '2.0', id: c.id, error: { message: 'unexpected' } };
    }))), slow);
  });
}).listen(18545, '127.0.0.1');

// An unlimited USDC approval to a plain address, as a wallet request.
const REQ = JSON.stringify({ method: 'eth_sendTransaction', params: [{ from: ME, to: USDC, chainId: '0x2105', data: '0x095ea7b3' + pad(PHISH) + 'f'.repeat(64) }] });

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
    await walletRow(sheet, 'A transaction or signature');
    const box = p.getByLabel('Transaction or signature request');

    // A bare 32-byte value is refused on the device: nothing is read.
    const h0 = hits;
    await box.fill('0x' + '4c'.repeat(32));
    await p.getByRole('button', { name: 'Check on this device' }).click();
    await p.getByText(/could also be a private key/).waitFor();
    assert.equal(hits, h0, 'a 32-byte value reached the node');
    // NIGHT-2b: the refusal offers the tick box's choice right under it; one tap looks the hash up (and ticks the box)
    const asHash = p.getByRole('button', { name: 'It is a transaction hash: look it up' });
    await asHash.click();
    for (let i = 0; i < 100 && hits === h0; i++) await p.waitForTimeout(100);
    assert.ok(hits > h0, 'the hash was not looked up after the one-tap choice');
    await p.locator('.tx-result, #tx-err').first().waitFor({ timeout: 30000 });
    assert.doesNotMatch(await p.locator('#tx-err').innerText().catch(() => ''), /could also be a private key/);
    assert.equal(await p.getByLabel(/This is a transaction hash/).isChecked(), true, 'the tick box does not show the choice');
    assert.equal(await asHash.count(), 0, 'the one-tap choice stays after it was made');
    await p.getByLabel(/This is a transaction hash/).uncheck();
    // NIGHT-2b: a well-known spender is named in the warning and in the address list, with the note that a name is not a verdict
    await box.fill('0x095ea7b3' + pad('0x000000000022D473030F116dDEE9F6B43aC78BA3') + 'f'.repeat(64));
    await p.getByRole('button', { name: 'Check on this device' }).click();
    await p.locator('.tx-result').waitFor({ timeout: 30000 });
    const known = await p.locator('.tx-result').innerText();
    assert.match(known, /Unlimited approval: Permit2 \(Uniswap token approval contract\) at 0x0000…8BA3 could take all of this token/);
    assert.match(known, /0x000000000022d473030f116ddee9f6b43ac78ba3 · Permit2 \(Uniswap token approval contract\)/);
    assert.match(known, /A well-known contract can still be used against you/);
    await p.locator('.tx-result').screenshot({ path: `${out}/permit2-named.png`, caret: 'initial' });
    // NIGHT-2c: legacy typed data (v1) shows its fields instead of 'missing types'
    await box.fill(JSON.stringify({ method: 'eth_signTypedData', params: [[{ type: 'string', name: 'Message', value: 'Log in to Example' }], '0x' + '11'.repeat(20)] }));
    await p.getByRole('button', { name: 'Check on this device' }).click();
    await p.locator('.tx-result').getByText(/Old typed-data format \(eth_signTypedData v1\): it names no contract or network/).waitFor({ timeout: 30000 });
    assert.match(await p.locator('.tx-result').innerText(), /message to sign · nothing flagged/);
    assert.equal(await p.locator('#tx-err').count(), 0, 'legacy typed data was refused');

    // A result belongs to its text: change the text while the first check still runs, and no result may show under it.
    slow = 250;
    await box.fill(REQ.replace('f'.repeat(64), '0'.repeat(64)));
    await p.getByRole('button', { name: 'Check on this device' }).click();
    await p.waitForTimeout(150);
    await box.fill(REQ);
    await p.waitForTimeout(2300); // longer than the whole first check (about 5 trips of 250 ms)
    assert.equal(await p.locator('.tx-result').count(), 0, 'the result of another request is shown');
    slow = 0;

    await p.getByRole('button', { name: 'Check on this device' }).click();
    const result = p.locator('.tx-result');
    await result.waitFor({ timeout: 30000 });
    const t = await result.innerText();
    assert.match(t, /transaction · approve · 1 danger · 1 caution/);
    assert.match(t, /Danger[\s\S]*plain address, not a contract/);
    assert.match(t, /Unlimited approval/);
    assert.match(t, new RegExp(`spender ${PHISH} · drainer\\.base\\.eth · plain address`, 'i'));
    assert.match(t, /A name says who set it up, not that it is safe/);
    assert.match(t, /Simulation \(latest state, nothing sent\)[\s\S]*Approval on USDC[\s\S]*may now take unlimited from your account/);
    assert.doesNotMatch(t, /leaving your account/); // an approval moves nothing yet
    assert.match(t, /Run as 0x[0-9a-fA-F]{40}, the sender the request names/); // U-simlogs: which account it ran as
    await p.screenshot({ path: `${out}/w2-txcheck-${name}.png`, caret: 'initial' });
    await auditOrThrow(p, `txcheck result ${name}`, { dialog: '[role=dialog]' });

    await p.getByRole('button', { name: 'Attach and ask the model' }).click();
    await sheet.waitFor({ state: 'detached', timeout: 10000 });
    const chip = p.locator('.doc-chip');
    await chip.getByText('check transaction').waitFor();
    assert.match(await chip.innerText(), /1 danger/);
    assert.match(await p.locator('textarea').inputValue(), /^What does this do if I sign it/);
    await p.screenshot({ path: `${out}/w2-txcheck-attached-${name}.png`, caret: 'initial' });
    await auditOrThrow(p, `txcheck attached ${name}`);
    await p.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    await p.keyboard.press('Control+Enter');
    await p.locator('.send:not(.stop)').waitFor({ timeout: 60000 });
    assert.equal(await p.locator('#guard-msg').count(), 0, 'the prompt guard stopped the hex report');
    assert.match(await p.locator('.msg.assistant').last().innerText(), /and an attached document/);
    r[name] = 'ok';
    await ctx.close();
  }
  assert.deepEqual([...methods].sort(), ['eth_call', 'eth_getCode', 'eth_getTransactionByHash', 'eth_simulateV1']); // read methods only (the hash: NIGHT-2b one-tap lookup)
  assert.ok(sourceAsked.length >= 2 && sourceAsked.every((u) => u.startsWith('/src/v2/contract/8453/')), JSON.stringify(sourceAsked));
  assert.deepEqual(direct, [], 'the browser called a node, the registry or the chain routes directly');
  assert.deepEqual(errors.filter((e) => !/favicon/.test(e)), []);
  console.log(JSON.stringify({ ok: true, ...r }));
} catch (e) {
  console.error(e); console.log(JSON.stringify({ ok: false, errors })); process.exitCode = 1;
} finally { await b.close(); node.close(); }
