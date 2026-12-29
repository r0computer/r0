// W3: every chain read the app makes goes through r0's relay (Oblivious HTTP to the gateway route /chain/read), so no
// RPC provider sees this device's IP next to the addresses it asks about. The relay sees the IP but not the request;
// r0's gateway sees the request but not the IP; the provider sees r0's server. The page's security policy no longer
// allows any RPC origin, so a direct read would be blocked.
// Writes never go this way: the gateway forwards only read methods, and r0 never sends transactions for the user.
import type { Config } from './api.ts';

export type RelayChain = 'base' | 'ethereum' | 'base-sepolia';
const CHAIN_IDS: Record<RelayChain, number> = { base: 8453, ethereum: 1, 'base-sepolia': 84532 };

/** NIGHT-41e: what a failed relay read says to the user. The gateway's short error codes ('busy, try again in a minute',
 *  'the chain provider did not answer') were shown as they came, in lower case, under buttons such as Review. */
export function relayReadError(status: number, error?: string): Error {
  if (status === 503) return new Error('Too many lookups are going through r0\'s relay right now. Try again in a minute.');
  if (status === 502) return new Error('The public node did not answer through r0\'s relay. Try again in a minute.');
  const t = (error ?? `r0's relay answered ${status}`).trim();
  return new Error((/^r0\b/.test(t) ? t : t.charAt(0).toUpperCase() + t.slice(1)).replace(/([^.!?])$/, '$1.')); // the name r0 stays lower case
}

/** One read (method + params) through the relay. Throws on an RPC error, with the node's message. */
export function relayRpc(cfg: Config | (() => Promise<Config>), chain: RelayChain) {
  return async (method: string, params: unknown[] = []): Promise<unknown> => {
    if (method === 'eth_chainId') return '0x' + CHAIN_IDS[chain].toString(16); // fixed by the chain we ask for
    const c = typeof cfg === 'function' ? await cfg() : cfg;
    const [{ ohttpJson }, { ohttp }] = await Promise.all([import('../../../attest/src/client.ts'), import('./api.ts')]);
    const r = await ohttpJson<{ results?: { result?: unknown; error?: string }[]; error?: string }>(ohttp(c), 'POST', '/chain/read', { chain, calls: [{ method, params }] });
    if (r.status !== 200 || !Array.isArray(r.data?.results)) throw relayReadError(r.status, r.data?.error);
    const x = r.data.results[0];
    if (!x || x.error !== undefined) throw new Error(x?.error ?? 'no answer');
    return x.result;
  };
}

/** Keeps only what a plain read needs: viem may add `from`, gas fields or leave the block tag out of an eth_call. */
export function shapeParams(method: string, params: unknown): unknown[] {
  const p = Array.isArray(params) ? [...params] : [];
  if (method !== 'eth_call') return p;
  const tx = (p[0] ?? {}) as Record<string, unknown>;
  return [{ to: tx.to, data: tx.data ?? tx.input ?? '0x' }, typeof p[1] === 'string' ? p[1] : 'latest'];
}

/** A viem transport over the relay. viem's plain reads (eth_call with {to, data}, eth_getCode, eth_blockNumber) pass
 *  the gateway's checks; anything else is refused there. */
export async function relayTransport(cfg: Config | (() => Promise<Config>), chain: RelayChain) {
  const { custom } = await import('viem');
  const rpc = relayRpc(cfg, chain);
  return custom({
    request: ({ method, params }: { method: string; params?: unknown }) => rpc(method, shapeParams(method, params)),
  }, { retryCount: 0 });
}
