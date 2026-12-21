// Onchain demo on a LOCAL ANVIL FORK of Base Sepolia (chain id 84532):
//  1. verify a live NEAR AI enclave offchain (same code as the browser),
//  2. record it in R0AttestationRegistry,
//  3. try the onchain Automata DCAP path with the raw quote (expected to fail until Intel collateral for this
//     platform is uploaded to Automata's onchain PCCS),
//  4. write a JSON report.
import fs from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, type Hex, defineChain } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { verifyNearReport, newNonce, nearReportUrl } from '../packages/attest/src/near.ts';
import { pccsFetcher } from '../packages/attest/src/dcap.ts';
import { verifyNrasResponse } from '../packages/attest/src/nvidia.ts';
import { REGISTRY_ABI } from '../packages/gateway/src/chain.ts';

const [rpc, deployFile, outFile, model = 'Qwen/Qwen3.8-27B'] = process.argv.slice(2);
const dep = JSON.parse(fs.readFileSync(deployFile, 'utf8'));
const env = Object.fromEntries(fs.readFileSync(process.env.HOME + '/work/.secrets/testnet.env', 'utf8').split('\n').filter(Boolean).map((l) => l.split('=')));
const chain = defineChain({ id: 84532, name: 'anvil-fork', nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const pub = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ chain, transport: http(rpc), account: privateKeyToAccount(env.TESTNET_PRIVATE_KEY as Hex) });

const nonce = newNonce();
const report = await (await fetch(nearReportUrl(model, nonce))).json();
const v = await verifyNearReport(report, {
  nonce, model, fetchCollateral: pccsFetcher(),
  verifyGpu: async (payload, n) => {
    const [r, k] = await Promise.all([fetch('https://nras.attestation.nvidia.com/v3/attest/gpu', { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload }), fetch('https://nras.attestation.nvidia.com/.well-known/jwks.json')]);
    return verifyNrasResponse(await r.json(), await k.json(), n);
  },
});
console.log('offchain verification:', v.state, v.checks.filter((c) => c.status !== 'pass').map((c) => `${c.id}:${c.status}`).join(' '));
if (!v.identity) throw new Error('verification failed');
const id = v.identity;
const h = (x: string) => ('0x' + x) as Hex;
const tx1 = await wallet.writeContract({ address: dep.registry, abi: REGISTRY_ABI, functionName: 'recordOffchain', args: [h(id.measurement), h(id.quoteHash!), h(id.composeHash!), h(id.mrTd!), 'near-ai', model, BigInt(Math.floor(Date.now() / 1000))] });
const rc1 = await pub.waitForTransactionReceipt({ hash: tx1 });
const [rec, recId, found] = (await pub.readContract({ address: dep.registry, abi: REGISTRY_ABI, functionName: 'latest', args: [h(id.measurement)] })) as any;
console.log('recordOffchain tx', tx1, 'gas', rc1.gasUsed, 'found', found, 'id', recId);

const quote = report.model_attestations.find((m: any) => m.model_name === model).intel_quote;
const DCAP_ABI = parseAbi(['function recordWithOnchainDcap(bytes quote, bytes32 measurement, bytes32 composeHash, string provider, string model) payable returns (uint256)']);
let onchain: any = {};
try {
  const sim = await pub.simulateContract({ account: wallet.account, address: dep.registry, abi: DCAP_ABI, functionName: 'recordWithOnchainDcap', args: [h(quote), h(id.measurement), h(id.composeHash!), 'near-ai', model], gas: 30_000_000n });
  const tx2 = await wallet.writeContract(sim.request);
  const rc2 = await pub.waitForTransactionReceipt({ hash: tx2 });
  onchain = { ok: true, tx: tx2, gas: rc2.gasUsed.toString() };
} catch (e: any) {
  onchain = { ok: false, reason: String(e.shortMessage ?? e.message).slice(0, 200) };
}
console.log('onchain DCAP:', onchain);
fs.writeFileSync(outFile, JSON.stringify({ when: new Date().toISOString(), network: 'anvil-fork of Base Sepolia (local, not public)', model, offchain: { state: v.state, measurement: id.measurement, quoteHash: id.quoteHash, mrtd: id.mrTd }, registry: { address: dep.registry, tx: tx1, gas: rc1.gasUsed.toString(), recordId: Number(recId), stored: { model: rec.model, provider: rec.provider, method: Number(rec.method) } }, onchainDcap: onchain }, null, 2));
