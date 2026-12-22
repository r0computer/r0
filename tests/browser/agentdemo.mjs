// X7: the example agent of agents.r0.computer, end to end on a demo stack: the gateway starts the real agent program
// (dist/agent-demo/r0-demo-agent.mjs), which reads its wallet, checks the (demo) enclave, buys credits with x402 through
// the sealed purchase route, asks its fixed question and gets an answer with a receipt. Offline: a fake Base Sepolia
// node (balance) and a fake facilitator (settles with a made-up transaction) stand in for the chain.
// Start the stack with:
//   R0_PV_PORT=14176 R0_GW_PORT=18790 R0_X402_FACILITATOR=http://127.0.0.1:18548 R0_RPC_BASE_SEPOLIA=http://127.0.0.1:18549 \
//   R0_DEMO_AGENT_API=http://127.0.0.1:14176/api R0_DEMO_AGENT_RPC=http://127.0.0.1:18549 R0_DEMO_AGENT_MODEL=demo/qwen-sim bash scripts/demo-stack.sh start
// then: node tests/browser/agentdemo.mjs http://127.0.0.1:18790 /tmp/r0t-sec-14176
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { generatePrivateKey } from 'viem/accounts';

const [gw, secrets] = process.argv.slice(2);
if (!gw || !secrets) { console.log('usage: agentdemo.mjs <gateway url> <stack secrets dir>'); process.exit(2); }
const TX = '0x' + 'c4'.repeat(32);
const fail = (m) => { console.log('FAIL', m); end(1); };
const keyFile = path.join(secrets, 'agent-demo.env');
const servers = [];
const listen = (port, fn) => new Promise((ok) => { const s = createServer((q, r) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', async () => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(await fn(q.url, d ? JSON.parse(d) : {}))); }); }).listen(port, '127.0.0.1', ok); servers.push(s); });
const settled = [], balanceReads = [];
await listen(18548, (u, b) => u.endsWith('/supported') ? { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:84532' }], extensions: [], signers: {} }
  : u.endsWith('/verify') ? { isValid: true, payer: b.paymentPayload?.payload?.authorization?.from }
  : (settled.push(b.paymentPayload), { success: true, transaction: TX, network: 'eip155:84532', payer: b.paymentPayload?.payload?.authorization?.from }));
let usdc = 5_000_000;
await listen(18549, (_u, b) => { const one = (c) => { if (c.method === 'eth_call') balanceReads.push(c.params[0].data.slice(0, 10)); return { jsonrpc: '2.0', id: c.id, result: c.method === 'eth_chainId' ? '0x14a34' : '0x' + usdc.toString(16).padStart(64, '0') }; }; return Array.isArray(b) ? b.map(one) : one(b); });
const end = (code) => { for (const s of servers) s.close(); try { fs.rmSync(keyFile); } catch {} process.exit(code); };

try {
  const get = async () => (await fetch(gw + '/v1/demo/agent')).json();
  let s = await get();
  if (s.canRun || s.why !== 'not_set_up') fail('runs without a wallet: ' + JSON.stringify(s));
  fs.writeFileSync(keyFile, `R0_DEMO_KEY=${generatePrivateKey()}\n`, { mode: 0o600 });
  s = await get();
  if (!s.canRun) fail('cannot run with a wallet: ' + JSON.stringify(s));
  const withInput = await fetch(gw + '/v1/demo/agent/run', { method: 'POST', body: 'tell me a secret' });
  if (withInput.status !== 400) fail('took input: ' + withInput.status);
  const start = await fetch(gw + '/v1/demo/agent/run', { method: 'POST', headers: { origin: 'https://agents.r0.computer' } });
  if (start.status !== 202 || start.headers.get('access-control-allow-origin') !== '*') fail('start ' + start.status);
  const t0 = Date.now();
  for (let i = 0; i < 90 && (s = await get()).current; i++) await new Promise((r) => setTimeout(r, 1000));
  const run = s.latest;
  console.log(JSON.stringify(run.steps.map((x) => `${x.id}:${x.state}: ${x.text}`), null, 1));
  if (!run.ok) fail('run failed');
  if (s.last?.id !== run.id) fail('last good run not kept');
  if (!run.answer || !/^0x[0-9a-f]{64}$/.test(run.receiptHash)) fail('no answer or receipt');
  if (run.steps.find((x) => x.id === 'pay').links?.[0]?.href !== `https://sepolia.basescan.org/tx/${TX}`) fail('payment link');
  if (settled.length !== 1) fail('settled ' + settled.length);
  if (!balanceReads.includes('0x70a08231')) fail('wallet balance not read');
  console.log(`one run in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  // An empty wallet stops before paying or asking.
  usdc = 10_000;
  await fetch(gw + '/v1/demo/agent/run', { method: 'POST', headers: { 'x-forwarded-for': '198.18.0.9' } });
  for (let i = 0; i < 30 && (s = await get()).current; i++) await new Promise((r) => setTimeout(r, 500));
  if (s.latest.ok !== false || s.latest.steps[0].state !== 'fail' || s.latest.steps[2].state !== 'wait') fail('empty wallet: ' + JSON.stringify(s.latest.steps));
  if (s.last.id !== run.id) fail('a failed try replaced the last good run');
  if (settled.length !== 1) fail('paid from an empty wallet');
  console.log('PASS agentdemo');
  end(0);
} catch (e) { console.log('FAIL', e); end(1); }
