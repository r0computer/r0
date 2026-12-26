// X402-live: one real test-USDC payment (R0_NETWORK=base: real USDC on Base mainnet, MT wallet only) for each item on r0's x402 shelf (credits, check, notary, report) against
// production, through the SDK code buyers use. Pays from the wallet whose key is in the file given (Base Sepolia test
// USDC only; the key is never printed). Results go to the output folder; the transaction hashes are printed.
// Usage (bundle first): node scripts/bundle-node.mjs tools/x402-shelf-live.ts dist/tools/x402-shelf-live.mjs
//   node dist/tools/x402-shelf-live.mjs <key file> <out dir> [check|notary|report|credits ...]
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { paidCheck, paidNotary, paidReport } from '../packages/cli/src/paidJobs.ts';
import { x402Credits, TokenPool } from '../packages/cli/src/agent.ts';

const [keyFile, outDir, ...only] = process.argv.slice(2);
if (!keyFile || !outDir) { console.error('usage: x402-shelf-live <key file> <out dir> [check|notary|report|credits ...]'); process.exit(2); }
const raw = fs.readFileSync(keyFile, 'utf8').split('\n').map((l) => l.trim()).map((l) => (l.includes('=') ? l.slice(l.indexOf('=') + 1) : l)).find((l) => /^(0x)?[0-9a-fA-F]{64}$/.test(l));
if (!raw) { console.error('no hex key in that file'); process.exit(2); }
const privateKey = (raw.startsWith('0x') ? raw : '0x' + raw) as `0x${string}`;
const api = process.env.R0_API ?? 'https://app.r0.computer/api';
// MAIN2 (after the owner's MAIN2 GO, 2026-12-26): R0_NETWORK=base pays real USDC on Base mainnet, only from the MT
// wallet (main-test.env), and stops before paying if it holds less than the four items cost (0.17 USDC).
const main = process.env.R0_NETWORK === 'base';
const network = main ? 'base' as const : undefined;
if (main) {
  const { privateKeyToAccount } = await import('viem/accounts');
  const { createPublicClient, http, parseAbi } = await import('viem');
  const { base } = await import('viem/chains');
  const who = privateKeyToAccount(privateKey).address;
  if (who.toLowerCase() !== '0x50838bce3e2d75b1226330b7107105be9a6aedb2') { console.error('mainnet: only the MT wallet pays here'); process.exit(2); }
  const pc = createPublicClient({ chain: base, transport: http('https://mainnet.base.org') });
  const have = await pc.readContract({ address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [who] });
  console.log(`mainnet: MT wallet ${who} holds ${Number(have) / 1e6} USDC`);
  if (have < 170_000n) { console.error('mainnet: less than 0.17 USDC, nothing paid'); process.exit(2); }
}
const want = (j: string) => !only.length || only.includes(j);
const save = (name: string, x: unknown) => fs.writeFileSync(path.join(outDir, name), JSON.stringify(x, null, 1) + '\n', { mode: 0o600 });
const rows: string[] = [];
let bad = 0;
async function step(name: string, f: () => Promise<{ tx?: string; ok: boolean; note: string }>) {
  if (!want(name)) return;
  const t0 = Date.now();
  try {
    const r = await f();
    rows.push(`${name}\t${r.ok ? 'ok' : 'NOT OK'}\t${r.tx ?? '-'}\t${((Date.now() - t0) / 1000).toFixed(1)} s\t${r.note}`);
    if (!r.ok) bad++;
  } catch (e: any) { bad++; rows.push(`${name}\tFAILED\t-\t${((Date.now() - t0) / 1000).toFixed(1)} s\t${String(e?.message ?? e).slice(0, 200)}`); }
}
await step('credits', async () => {
  let tx: string | undefined, n = 0;
  const pool = new TokenPool(path.join(outDir, 'credits-pool.json'), fs);
  const src = x402Credits({ api, privateKey, pool, network, onBuy: (c, t) => { n = c; tx = t; } });
  await src.take(1);
  return { tx, ok: n === 100, note: `${n} blind credits (pool kept in the out dir)` };
});
await step('check', async () => {
  const r = await paidCheck({ api, privateKey, network, model: process.env.R0_CHECK_MODEL ?? 'Qwen/Qwen3.6-35B-A3B-FP8' });
  save('check.json', r.result);
  return { tx: r.payment.tx, ok: r.verdict.ok, note: `${r.result.check.input.model}: ${r.result.check.result.state}, replay ${r.verdict.mismatches.length ? 'differs' : 'same'}` };
});
await step('notary', async () => {
  const hash = '0x' + createHash('sha256').update(`r0 X402-live test ${new Date().toISOString()}`).digest('hex');
  const r = await paidNotary({ api, privateKey, network, hash });
  save('notary.json', r.result);
  return { tx: r.payment.tx, ok: r.status.noteValid === true, note: `hash ${hash}, ${r.status.outcome.state}, batch due ${r.result.note.batchDue}` };
});
await step('report', async () => {
  const r = await paidReport({ api, privateKey, network, address: process.env.R0_REPORT_ADDRESS ?? '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' });
  save('report.json', r.result);
  return { tx: r.payment.tx, ok: r.verdict.ok, note: `${r.result.report.model} via ${r.result.report.provider}, block ${r.result.report.facts.block}` };
});
console.log(rows.join('\n'));
process.exit(bad ? 1 : 0);
