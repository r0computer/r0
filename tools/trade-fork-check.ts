// W-trade check on a local anvil fork of Base MAINNET (nothing is sent to the real chain, no real funds, no key): the
// app's own code parses the words, quotes through QuoterV2, builds the plan; an anvil dev account signs on the fork.
// Checks each trade receives at least the minimum, pays exactly the amount, and leaves no approval behind.
//   bash -c 'anvil --fork-url https://base-rpc.publicnode.com --port 18548 --chain-id 8453 --silent & sleep 8; npx tsx tools/trade-fork-check.ts http://127.0.0.1:18548; kill %1'
import { createPublicClient, createWalletClient, http, parseAbi, formatUnits } from 'viem';
import { base } from 'viem/chains';
import { parseIntent, getQuote, buildPlan, NETS, type Reader } from '../packages/app/src/lib/swap.ts';
const RPC = process.argv[2] ?? 'http://127.0.0.1:18548';
const N = NETS.base;
const ME = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' as const; // anvil dev account 0 (unlocked on the fork)
const pub = createPublicClient({ chain: base, transport: http(RPC) });
const wal = createWalletClient({ chain: base, transport: http(RPC), account: ME });
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)']);
const rpc = async (body: unknown) => (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const read: Reader = async (c, calls) => {
  if (c !== 'base') throw new Error('asked the wrong network: ' + c);
  const j: any[] = await rpc(calls.map((x, id) => ({ jsonrpc: '2.0', id, ...x })));
  return calls.map((_, i) => { const x = j.find((y) => y.id === i); return x?.error ? { error: x.error.message } : { result: x?.result }; });
};
if ((await pub.getChainId()) !== 8453) throw new Error('not a Base mainnet fork');
await rpc({ jsonrpc: '2.0', id: 1, method: 'anvil_setBalance', params: [ME, '0x8AC7230489E80000'] }); // 10 ETH, fork only
// The dev account's key is public, and on Base mainnet it carries an EIP-7702 delegation to a contract that forwards
// any ETH it receives (found 2026-12-23: the ETH from a USDC -> ETH swap vanished). Clear it on the fork.
await rpc({ jsonrpc: '2.0', id: 2, method: 'anvil_setCode', params: [ME, '0x'] });
const bal = (s: string) => N.tokens[s].native ? pub.getBalance({ address: ME }) : pub.readContract({ address: N.tokens[s].address, abi: ERC20, functionName: 'balanceOf', args: [ME] });
async function run(text: string) {
  const p = parseIntent(text, 'base') as any;
  if (!p?.intent) throw new Error(`${text}: ${p?.error ?? 'not parsed'}`);
  const { pay, receive } = p.intent;
  const q = await getQuote(read, p.intent, ME);
  const plan = buildPlan(q, ME, 100);
  const [i0, o0] = [await bal(pay), await bal(receive)];
  let gas = 0n;
  for (const t of plan.txs) {
    const h = await wal.sendTransaction({ to: t.to as `0x${string}`, data: t.data, value: t.value });
    const rc = await pub.waitForTransactionReceipt({ hash: h });
    if (rc.status !== 'success') throw new Error(`${t.what}: reverted`);
    gas += rc.gasUsed * rc.effectiveGasPrice + ((rc as any).l1Fee ?? 0n); // Base also charges an L1 data fee
  }
  const [i1, o1] = [await bal(pay), await bal(receive)];
  const paid = i0 - i1 - (N.tokens[pay].native ? gas : 0n), got = o1 - o0 + (N.tokens[receive].native ? gas : 0n);
  const allowance = N.tokens[pay].native ? 0n : await pub.readContract({ address: N.tokens[pay].address, abi: ERC20, functionName: 'allowance', args: [ME, N.router] });
  console.log(JSON.stringify({ text, fee: q.fee, txs: plan.txs.length, paid: formatUnits(paid, N.tokens[pay].decimals), got: formatUnits(got, N.tokens[receive].decimals), minOut: formatUnits(plan.minOut, N.tokens[receive].decimals), allowanceAfter: allowance.toString() }));
  if (paid !== p.intent.amountIn) throw new Error(`${text}: paid ${paid}, not exactly ${p.intent.amountIn}`);
  if (got < plan.minOut) throw new Error(`${text}: received less than the minimum`);
  if (allowance !== 0n) throw new Error(`${text}: approval not used up exactly`);
}
await run('swap 0.01 ETH to USDC');
await run('buy 5 USDC of ETH');
await run('swap 5 USDC to AERO');
await run('swap 1 AERO to USDC');
await run('swap 0.001 ETH to cbBTC');
const bad = parseIntent('swap 5 USDC to PEPE', 'base') as any;
if (!bad?.error?.includes('Other tokens are refused')) throw new Error('an unlisted token was not refused');
console.log('ok');
