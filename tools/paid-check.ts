// Read-only check of the onchain payment lookup (x402Paid.ts) against a real USDC authorization on Base Sepolia.
//   node scripts/bundle-node.mjs tools/paid-check.ts dist/tools/paid-check.mjs && node dist/tools/paid-check.mjs
// Exits 1 unless a recent payment is found and a larger amount or another nonce is not.
import { createPublicClient, http, parseAbiItem, parseAbi, parseEventLogs } from 'viem';
import { baseSepolia } from 'viem/chains';
import { paidLookup, LOG_RANGE } from '../packages/gateway/src/x402Paid.ts';
const c = createPublicClient({ chain: baseSepolia, transport: http(process.env.R0_BASE_RPC ?? 'https://sepolia.base.org') });
const asset = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const head = await c.getBlockNumber();
let l: any;
for (let i = 0n; i < 10n && !l; i++) l = (await c.getLogs({ address: asset, event: parseAbiItem('event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)'), fromBlock: head - (i + 1n) * LOG_RANGE + 1n, toBlock: head - i * LOG_RANGE }))[0];
if (!l) { console.log('no authorization used in the last 2000 blocks: nothing to check against'); process.exit(1); }
const r = await c.getTransactionReceipt({ hash: l.transactionHash });
const t: any = parseEventLogs({ abi: parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']), logs: r.logs }).find((x: any) => x.args.from.toLowerCase() === l.args.authorizer.toLowerCase());
const q = { from: l.args.authorizer, nonce: l.args.nonce, asset, payTo: t.args.to, amount: String(t.args.value), block: l.blockNumber - 300n }; // an older try: needs a second range
const p = paidLookup();
const [found, more, other] = await Promise.all([p.paid(q), p.paid({ ...q, amount: String(t.args.value + 1n) }), p.paid({ ...q, nonce: '0x' + '01'.repeat(32) })]);
const ok = found === l.transactionHash && more === undefined && other === undefined;
console.log(ok ? 'ok' : 'FAIL', { found, more, other, blocksBack: String(head - l.blockNumber) });
process.exit(ok ? 0 : 1);
