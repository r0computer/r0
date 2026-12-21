// W7 check on a local anvil fork of Base Sepolia (nothing public, no real funds): quote with the app's code, build the
// plan, send it from an anvil dev account, and check the balances. Also checks that the exact approval is used up
// (allowance back to 0 after the swap).
//   bash -c 'anvil --fork-url https://sepolia.base.org --port 18546 --chain-id 84532 --silent & sleep 6; npx tsx tools/swap-fork-check.ts http://127.0.0.1:18546; kill %1'
import { createPublicClient, createWalletClient, http, parseAbi, formatUnits } from 'viem';
import { baseSepolia } from 'viem/chains';
import { parseIntent, getQuote, buildPlan, TOKENS, UNI, type Reader } from '../packages/app/src/lib/swap.ts';
const RPC = process.argv[2] ?? 'http://127.0.0.1:18546';
const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as const; // anvil dev account 0 (unlocked on the fork)
const pub = createPublicClient({ chain: baseSepolia, transport: http(RPC) });
const wal = createWalletClient({ chain: baseSepolia, transport: http(RPC), account: ME });
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)']);
const read: Reader = async (_c, calls) => {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(calls.map((c, id) => ({ jsonrpc: '2.0', id, ...c }))) });
  const j: any[] = await r.json();
  return calls.map((_, i) => { const x = j.find((y) => y.id === i); return x?.error ? { error: x.error.message } : { result: x?.result }; });
};
await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'anvil_setBalance', params: [ME, '0x8AC7230489E80000'] }) });
const usdc = () => pub.readContract({ address: TOKENS.USDC.address, abi: ERC20, functionName: 'balanceOf', args: [ME] });
async function run(text: string) {
  const q = await getQuote(read, (parseIntent(text) as any).intent, ME);
  const plan = buildPlan(q, ME, 100);
  const [e0, u0] = [await pub.getBalance({ address: ME }), await usdc()];
  for (const t of plan.txs) {
    const h = await wal.sendTransaction({ to: t.to as `0x${string}`, data: t.data, value: t.value });
    const rc = await pub.waitForTransactionReceipt({ hash: h });
    if (rc.status !== 'success') throw new Error(`${t.what}: reverted`);
  }
  const [e1, u1] = [await pub.getBalance({ address: ME }), await usdc()];
  const allowance = await pub.readContract({ address: TOKENS.USDC.address, abi: ERC20, functionName: 'allowance', args: [ME, UNI.router] });
  console.log(JSON.stringify({ text, fee: q.fee, txs: plan.txs.length, quotedOut: q.amountOut.toString(), minOut: plan.minOut.toString(), ethDelta: formatUnits(e1 - e0, 18), usdcDelta: formatUnits(u1 - u0, 6), allowanceAfter: allowance.toString() }));
  return { q, plan, e0, e1, u0, u1, allowance };
}
const a = await run('swap 0.001 ETH to USDC');
if (!(a.u1 - a.u0 >= a.plan.minOut)) throw new Error('ETH -> USDC: received less than the minimum');
const b = await run('buy 1 USDC of ETH');
if (b.u0 - b.u1 !== 1_000_000n) throw new Error('USDC -> ETH: did not pay exactly 1 USDC');
if (b.allowance !== 0n) throw new Error('approval not used up exactly');
console.log('ok');
