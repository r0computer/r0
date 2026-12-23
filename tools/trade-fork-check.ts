// W-trade check on a local anvil fork of Base MAINNET (nothing is sent to the real chain, no real funds, no key): the
// app's own code parses the words, quotes through QuoterV2, builds the plan; an anvil dev account signs on the fork.
// Checks each trade receives at least the minimum, pays exactly the amount, and leaves no approval behind. Exact output
// ("buy 0.001 eth with usdc", W-trade-out): receives exactly the amount, pays at most the maximum, unused ETH comes back.
// Every trade must have a measurable price impact (W-trade-ref), or mainnet would refuse it.
//   bash -c 'anvil --fork-url https://base-rpc.publicnode.com --port 18548 --chain-id 8453 --silent & sleep 8; npx tsx tools/trade-fork-check.ts http://127.0.0.1:18548; kill %1'
import { createPublicClient, createWalletClient, http, parseAbi, formatUnits } from 'viem';
import { base } from 'viem/chains';
import { parseIntent, getQuote, buildPlan, resolvePart, simulatePlan, impactBps, NETS, type Reader } from '../packages/app/src/lib/swap.ts';
import { parseOrder } from '../packages/app/src/lib/tradeOrder.ts';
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
  // eth_simulateV1 answers with blocks; r0's server passes on the first block's calls (gateway chainRead.ts), so do the same.
  return calls.map((c, i) => { const x = j.find((y) => y.id === i); return x?.error ? { error: x.error.message } : { result: c.method === 'eth_simulateV1' && Array.isArray(x?.result) ? x.result[0]?.calls : x?.result }; });
};
if ((await pub.getChainId()) !== 8453) throw new Error('not a Base mainnet fork');
await rpc({ jsonrpc: '2.0', id: 1, method: 'anvil_setBalance', params: [ME, '0x8AC7230489E80000'] }); // 10 ETH, fork only
// The dev account's key is public, and on Base mainnet it carries an EIP-7702 delegation to a contract that forwards
// any ETH it receives (found 2026-12-23: the ETH from a USDC -> ETH swap vanished). Clear it on the fork.
await rpc({ jsonrpc: '2.0', id: 2, method: 'anvil_setCode', params: [ME, '0x'] });
const bal = (s: string) => N.tokens[s].native ? pub.getBalance({ address: ME }) : pub.readContract({ address: N.tokens[s].address, abi: ERC20, functionName: 'balanceOf', args: [ME] });
async function run(text: string) {
  // W-trade-chat: the typed words go through the app's order reader; a part of the balance is read on the fork.
  const o = parseOrder(text, 'base');
  if (o?.kind !== 'order') throw new Error(`${text}: ${JSON.stringify(o)}`);
  const p = { intent: await resolvePart(read, o.intent, ME) };
  const { pay, receive } = p.intent;
  const q = await getQuote(read, p.intent, ME);
  const plan = buildPlan(q, ME, 100, undefined, true);
  const sim = await simulatePlan(read, q, plan, ME);
  if (!sim.ok) throw new Error(`${text}: simulation failed: ${sim.why}`);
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
  console.log(JSON.stringify({ text, fee: q.fee, txs: plan.txs.length, paid: formatUnits(paid, N.tokens[pay].decimals), got: formatUnits(got, N.tokens[receive].decimals), simulated: formatUnits(sim.received, N.tokens[receive].decimals), impactBps: impactBps(q), minOut: formatUnits(plan.minOut, N.tokens[receive].decimals), maxIn: formatUnits(plan.maxIn, N.tokens[pay].decimals), allowanceAfter: allowance.toString() }));
  if (impactBps(q) === undefined) throw new Error(`${text}: price impact not measurable, mainnet would refuse it`);
  if (p.intent.out !== undefined) {
    if (got !== p.intent.out) throw new Error(`${text}: received ${got}, not exactly ${p.intent.out}`);
    if (paid > plan.maxIn || paid <= 0n) throw new Error(`${text}: paid ${paid}, above the maximum ${plan.maxIn}`);
  } else if (paid !== p.intent.amountIn) throw new Error(`${text}: paid ${paid}, not exactly ${p.intent.amountIn}`);
  if (got < plan.minOut) throw new Error(`${text}: received less than the minimum`);
  if (allowance !== 0n) throw new Error(`${text}: approval not used up exactly`);
}
await run('swap 0.03 ETH to USDC');
await run('buy 5 USDC of ETH');
await run('buy 5 usd of eth');
await run('swap 5 USDC to AERO');
await run('swap 1 AERO to USDC');
await run('5 dolarlik aero al');
await run('sell half my aero for usdc');
await run('swap 0.001 ETH to cbBTC');
await run("cbbtc'min yarisini eth'ye sat");
// W-trade-out: exact amounts bought, paid in a token (approval set back to 0) and in ETH (refund in the same call)
await run('buy 0.001 eth with usdc');
await run('buy 3 usdc with eth');
await run('buy 2 aero with usdc');
await run('buy 0.00002 cbbtc with eth');
// W-trade-ref: a tiny trade of an 8-decimal token (was refused: "impact could not be measured")
await run('swap 0.00001 cbBTC to ETH');
for (const t of ['should i buy eth?', 'how do i buy eth']) if (parseOrder(t, 'base') !== undefined) throw new Error(`${t}: read as an order`);
if (parseOrder('swap 0.1 eth to NVDAc', 'base', (w) => (/^nvdac$/i.test(w) ? { symbol: 'NVDAc', contract: '0x' + '1'.repeat(40) } : undefined))?.kind !== 'stock') throw new Error('a tokenized stock was offered');
const bad = parseIntent('swap 5 USDC to PEPE', 'base') as any;
if (!bad?.error?.includes('Other tokens are refused')) throw new Error('an unlisted token was not refused');
console.log('ok');
