// U-settleunknown: did this payment reach r0's address? Asked on Base Sepolia when the facilitator gave no clear answer
// (timeout, crash). An authorization that was used is public, so on its own it proves nothing about who is asking: the
// caller (x402.ts) asks only for a request it had itself verified before settlement, once per authorization.
import { createPublicClient, http, parseAbi, parseAbiItem, parseEventLogs, type Address, type Hex } from 'viem';
import { base, baseSepolia } from 'viem/chains';

export interface PaidQuery { from: string; nonce: string; asset: string; payTo: string; amount: string; /** chain height when settlement was tried */ block: bigint }
export interface PaidLookup { height(): Promise<bigint>; paid(q: PaidQuery): Promise<string | undefined>;
  /** MAIN-all: true when transaction `tx` succeeded, used THIS authorization (AuthorizationUsed with the payer and
   *  nonce, X-402known: else a facilitator could point at an older payment of the same wallet) and moved at least
   *  `amount` of `asset` from the payer to the payee */
  confirm?(tx: string, q: Omit<PaidQuery, 'block'>): Promise<boolean> }

const USED = parseAbiItem('event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)');
const TRANSFER = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);
/** An authorization lives 5 minutes (150 blocks of 2 s); the margin covers slow clocks. */
export const LOOK_BLOCKS = 900n;
/** Base's public RPC answers log queries over at most 200 blocks. */
export const LOG_RANGE = 200n;

/** MAIN2: `mainnet` reads Base mainnet instead (its public node refuses log queries: give an RPC that allows them). */
export function paidLookup(rpc = process.env.R0_BASE_RPC ?? 'https://sepolia.base.org', client: any = createPublicClient({ chain: baseSepolia, transport: http(rpc, { timeout: 8000 }) })): PaidLookup {
  return {
    height: () => client.getBlockNumber(),
    /** The transaction that used the authorization and moved at least `amount` from the payer to r0, if there is one.
     *  A cancelled authorization has no AuthorizationUsed event. */
    async paid(q) {
      const head: bigint = await client.getBlockNumber();
      const fromBlock = q.block > 10n ? q.block - 10n : 0n;
      const toBlock = fromBlock + LOOK_BLOCKS < head ? fromBlock + LOOK_BLOCKS : head;
      const logs: any[] = [];
      for (let a = fromBlock; a <= toBlock && !logs.length; a += LOG_RANGE) {
        const end = a + LOG_RANGE - 1n;
        logs.push(...await client.getLogs({ address: q.asset as Address, event: USED, args: { authorizer: q.from as Address, nonce: q.nonce as Hex }, fromBlock: a, toBlock: end < toBlock ? end : toBlock }));
      }
      for (const l of logs) {
        const r = await client.getTransactionReceipt({ hash: l.transactionHash });
        if (r.status !== 'success') continue;
        const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
        const moved = parseEventLogs({ abi: TRANSFER, logs: r.logs }).some((t: any) => same(t.address, q.asset) && same(t.args.from, q.from) && same(t.args.to, q.payTo) && t.args.value >= BigInt(q.amount));
        if (moved) return l.transactionHash as string;
      }
      return undefined;
    },
    async confirm(tx, q) {
      if (!/^0x[0-9a-fA-F]{64}$/.test(tx)) return false;
      const r = await client.getTransactionReceipt({ hash: tx as Hex });
      if (r.status !== 'success') return false;
      const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
      const used = parseEventLogs({ abi: [USED], logs: r.logs }).some((u: any) => same(u.address, q.asset) && same(u.args.authorizer, q.from) && same(u.args.nonce, q.nonce));
      return used && parseEventLogs({ abi: TRANSFER, logs: r.logs }).some((t: any) => same(t.address, q.asset) && same(t.args.from, q.from) && same(t.args.to, q.payTo) && t.args.value >= BigInt(q.amount));
    },
  };
}
export const mainnetPaidLookup = (rpc: string) => paidLookup(rpc, createPublicClient({ chain: base, transport: http(rpc, { timeout: 8000 }) }));
