// MAIN1 step 2: full dry run on a local anvil fork of Base mainnet (nothing is sent to the real chain).
// Deploys with the real deploy code, records enclaves, anchors a batch, checks the roles, and prices it all at
// today's mainnet fees (execution gas from the fork, L1 data fee from Base's fee contract on the fork).
// Usage: node dist/tools/mainnet-dryrun.mjs <fork rpc> <out.json>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, parseAbi, defineChain, type Hex, type Address, encodeFunctionData } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';
import { estimateL1Fee } from 'viem/op-stack';
import { autoDeploy, MAINNET_OWNER, MAINNET_OPERATOR } from '../packages/gateway/src/testnetDeploy.ts';
import { SpendGuard } from '../packages/gateway/src/spendGuard.ts';
import { REGISTRY_ABI, ANCHOR_ABI } from '../packages/gateway/src/chain.ts';

const [rpc, out] = process.argv.slice(2);
const chain = defineChain({ ...base, rpcUrls: { default: { http: [rpc] } } });
const pub = createPublicClient({ chain, transport: http(rpc) });
// anvil's first test key: plays the hot key on the fork only.
const pk = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex;
const me = privateKeyToAccount(pk);
const wallet = createWalletClient({ chain, transport: http(rpc), account: me });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-dry-'));
const guard = new SpendGuard(path.join(tmp, 'spend.json'));
const ethText = (w: bigint) => (Number(w) / 1e18).toFixed(9);
const report: any = { forkOf: 'Base mainnet (8453)', block: Number(await pub.getBlockNumber()), owner: MAINNET_OWNER, realOperator: MAINNET_OPERATOR, forkOperator: me.address, steps: [] };
const step = (name: string, ok: boolean, extra: object = {}) => { report.steps.push({ name, ok, ...extra }); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`, Object.keys(extra).length ? JSON.stringify(extra) : ''); if (!ok) process.exitCode = 1; };

const refused = await autoDeploy({ privateKey: pk, deploymentsDir: tmp, rpc, network: 'base' });
step('refuses mainnet without --mainnet', refused.state === 'refused');
const d = await autoDeploy({ privateKey: pk, deploymentsDir: tmp, rpc, network: 'base', mainnet: true, owner: MAINNET_OWNER, operator: me.address, guard });
step('deploy', d.state === 'deployed', d.state === 'deployed' ? { registry: d.deployment.registry, anchor: d.deployment.anchor } : { why: (d as any).reason });
if (d.state !== 'deployed') process.exit(1);
const { registry, anchor } = d.deployment;
const again = await autoDeploy({ privateKey: pk, deploymentsDir: tmp, rpc, network: 'base', mainnet: true, owner: MAINNET_OWNER, operator: me.address, guard });
step('second run sends nothing', again.state === 'already');

const roles = parseAbi(['function owner() view returns (address)', 'function anchorers(address) view returns (bool)', 'function attesters(address) view returns (bool)', 'function setAnchorer(address,bool)', 'function setAttester(address,bool)', 'function transferOwnership(address)', 'function dcap() view returns (address)']);
const rd = (address: Address, functionName: string, args: any[] = []) => pub.readContract({ address, abi: roles, functionName, args } as any) as Promise<any>;
step('owner of both is the owner wallet', String(await rd(anchor, 'owner')) === MAINNET_OWNER && String(await rd(registry, 'owner')) === MAINNET_OWNER);
step('deploying key is operator only', await rd(anchor, 'anchorers', [me.address]) && await rd(registry, 'attesters', [me.address]));
step('no onchain quote verifier set', /^0x0{40}$/.test(String(await rd(registry, 'dcap'))));

// Real transactions on the fork, with their gas.
const costs: { what: string; gas: bigint; l1: bigint; data: Hex }[] = [];
const send = async (what: string, address: Address, abi: any, functionName: string, args: any[]) => {
  const data = encodeFunctionData({ abi, functionName, args } as any);
  const hash = await wallet.sendTransaction({ to: address, data, account: me, chain } as any);
  const rc = await pub.waitForTransactionReceipt({ hash });
  const l1 = await estimateL1Fee(pub as any, { account: me, chain, to: address, data } as any);
  costs.push({ what, gas: rc.gasUsed, l1, data });
  return rc;
};
const mrtd = ('0x' + 'ab'.repeat(48)) as Hex;
for (let i = 1; i <= 3; i++) {
  const rc = await send('record enclave', registry, REGISTRY_ABI, 'recordOffchain', [('0x' + String(i).padStart(64, '0')) as Hex, ('0x' + 'cd'.repeat(32)) as Hex, ('0x' + 'ef'.repeat(32)) as Hex, mrtd, 'near-ai', 'deepseek-ai/DeepSeek-V4.1-Flash-FP8', BigInt(Math.floor(Date.now() / 1000))]);
  step(`record enclave ${i}`, rc.status === 'success');
}
const root = ('0x' + '11'.repeat(32)) as Hex;
const rc = await send('anchor batch', anchor, ANCHOR_ABI, 'anchor', [root, 17]);
step('anchor batch', rc.status === 'success' && (await pub.readContract({ address: anchor, abi: ANCHOR_ABI, functionName: 'anchoredAt', args: [root] })) > 0n);

// Role checks: anyone else is refused; the operator cannot change roles; the owner can.
const stranger = '0x000000000000000000000000000000000000dEaD' as Address;
const tryAs = async (from: Address, address: Address, abi: any, functionName: string, args: any[]) => {
  try { await pub.call({ account: from, to: address, data: encodeFunctionData({ abi, functionName, args } as any) }); return true; } catch { return false; }
};
step('a stranger cannot anchor', !(await tryAs(stranger, anchor, ANCHOR_ABI, 'anchor', [('0x' + '22'.repeat(32)) as Hex, 1])));
step('a stranger cannot record', !(await tryAs(stranger, registry, REGISTRY_ABI, 'recordOffchain', [root, root, root, mrtd, 'p', 'm', 1n])));
step('the real hot wallet has no role on this fork deployment', !(await tryAs(MAINNET_OPERATOR, anchor, ANCHOR_ABI, 'anchor', [('0x' + '23'.repeat(32)) as Hex, 1])));
step('operator cannot add an anchorer', !(await tryAs(me.address, anchor, roles, 'setAnchorer', [stranger, true])));
step('operator cannot add an attester', !(await tryAs(me.address, registry, roles, 'setAttester', [stranger, true])));
step('operator cannot take ownership', !(await tryAs(me.address, anchor, roles, 'transferOwnership', [me.address])) && !(await tryAs(me.address, registry, roles, 'transferOwnership', [me.address])));
step('owner can change roles', await tryAs(MAINNET_OWNER, anchor, roles, 'setAnchorer', [stranger, true]) && await tryAs(MAINNET_OWNER, registry, roles, 'setAttester', [stranger, true]));
step('same root twice is refused', !(await tryAs(me.address, anchor, ANCHOR_ABI, 'anchor', [root, 17])));

// Prices: the fork's base fee is today's mainnet base fee; a priority fee as the wallet would pay it.
const block = await pub.getBlock();
// anvil answers 1 gwei for the tip; the real chain's own suggestion is passed in (eth_maxPriorityFeePerGas on mainnet).
const prio = BigInt(process.env.R0_DRY_PRIO_WEI ?? '1000000');
const gasPrice = (block.baseFeePerGas ?? 0n) + prio;
const deploys = await Promise.all((['registry', 'anchor'] as const).map(async (what) => {
  const h = d.deployment.txs![what] as Hex;
  const [r, t] = await Promise.all([pub.getTransactionReceipt({ hash: h }), pub.getTransaction({ hash: h })]);
  const l1 = await estimateL1Fee(pub as any, { account: me, chain, data: t.input, to: undefined } as any);
  return { what: `deploy ${what}`, gas: r.gasUsed, wei: r.gasUsed * gasPrice + l1, l1 };
}));
const deployWei = deploys.reduce((a, e) => a + e.wei, 0n);
const avg = (w: string) => { const c = costs.filter((x) => x.what === w); return { gas: c.reduce((a, x) => a + x.gas, 0n) / BigInt(c.length), l1: c.reduce((a, x) => a + x.l1, 0n) / BigInt(c.length) }; };
const rec = avg('record enclave'), anc = avg('anchor batch');
const recWei = rec.gas * gasPrice + rec.l1, ancWei = anc.gas * gasPrice + anc.l1;
// A full day: 24 anchoring rounds (the gateway skips empty hours) and the enclave records of 4 registry rounds.
const records = Number(process.env.R0_DRY_RECORDS ?? 30);
const dayWei = 24n * ancWei + BigInt(records) * recWei;
report.prices = {
  baseFeeGwei: Number(block.baseFeePerGas ?? 0n) / 1e9, priorityGwei: Number(prio) / 1e9,
  deploy: { both: ethText(deployWei), entries: deploys.map((e) => ({ what: e.what, gas: Number(e.gas), l1FeeEth: ethText(e.l1), eth: ethText(e.wei) })) },
  recordEnclave: { gas: Number(rec.gas), l1FeeEth: ethText(rec.l1), eth: ethText(recWei) },
  anchorBatch: { gas: Number(anc.gas), l1FeeEth: ethText(anc.l1), eth: ethText(ancWei) },
  fullDay: { anchors: 24, records, eth: ethText(dayWei), note: 'upper bound: empty hours send nothing, records only when an enclave changes' },
  limitPerDayEth: ethText(guard.limitWei),
};
console.log(JSON.stringify(report.prices, null, 1));
fs.writeFileSync(out, JSON.stringify(report, (_k, v) => typeof v === 'bigint' ? v.toString() : v, 1) + '\n');
fs.rmSync(tmp, { recursive: true, force: true });
