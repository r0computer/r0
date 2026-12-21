// X2, live and read-only: every batch in the public list gives a root that r0's contract holds, and the block named for
// it holds that event. Usage: node tools/batch-list-check.ts [list url]
import { buildTree, directRpc, parseList, ANCHOR_CONTRACT, ANCHORED_AT, ROOT_ANCHORED } from '../packages/attest/src/anchorCheck.ts';
const url = process.argv[2] ?? 'https://proof.r0.computer/batches.json';
const list = parseList(await (await fetch(url)).json());
if (!list) throw new Error('not a batch list: ' + url);
const rpc = directRpc('https://base-sepolia-rpc.publicnode.com');
let bad = 0, n = 0;
for (const b of list.batches) {
  const { root } = buildTree(b.leaves), at = '0x' + (b.block ?? 0).toString(16);
  const time = Number(await rpc('eth_call', [{ to: ANCHOR_CONTRACT, data: ANCHORED_AT + root.slice(2) }, 'latest']));
  const ev = await rpc('eth_getLogs', [{ address: ANCHOR_CONTRACT, fromBlock: at, toBlock: at, topics: [ROOT_ANCHORED, null, root] }]) as any[];
  const ok = time > 0 && ev.length === 1 && Number(ev[0].topics[1]) === b.batch && ev[0].transactionHash === b.tx;
  n += b.leaves.length; if (!ok) { bad++; console.log('MISMATCH', b.batch, root); }
}
console.log(`${url}: ${list.batches.length} batches, ${n} receipts, ${bad} mismatches; complete up to ${new Date(list.upTo).toISOString()}, next round ${new Date(list.nextAt).toISOString()}`);
process.exit(bad ? 1 : 0);
