// W4: Basename and ENS names for addresses, read through r0's relay (W3). A name is shown only when it is verified
// both ways: the address's primary (reverse) record names it, AND that name's forward record points back to the same
// address. Anyone can set any reverse record, so without the forward check a scam address could call itself
// "vitalik.eth". Only plain lowercase ASCII names ending in .eth are shown (no look-alike Unicode letters), at most 64
// characters, so a name cannot carry instructions for the model beyond a short label.
// Offchain names (resolvers that answer through a web gateway, CCIP-Read) are not followed: no request goes anywhere but
// the relay, and such names are simply not shown.
import { encodeFunctionData, decodeFunctionResult, namehash, parseAbi } from 'viem';
import type { Reader, ChainId } from './walletInsight.ts';

/** Registry and reverse-node suffix per chain: ENS on Ethereum (addr.reverse), Basenames on Base (ENSIP-11 coin type
 *  0x80000000 | 8453 = 80002105). Checked live 2026-12-20: vitalik.eth, jesse.base.eth, base.base.eth verify both ways. */
export const REGISTRY: Record<ChainId, { registry: `0x${string}`; reverse: string; label: string }> = {
  base: { registry: '0xb94704422c2a1e396835a571837aa5ae53285a95', reverse: '80002105.reverse', label: 'Basename' },
  ethereum: { registry: '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e', reverse: 'addr.reverse', label: 'ENS' },
};
const REG = parseAbi(['function resolver(bytes32 node) view returns (address)']);
const RES = parseAbi(['function name(bytes32 node) view returns (string)', 'function addr(bytes32 node) view returns (address)']);
export const NAME_RE = /^(?=.{3,64}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.eth$/;
const ZERO = '0x0000000000000000000000000000000000000000';
const MAX = 24;
const TTL = 10 * 60_000;

export interface Name { name: string; chain: ChainId; label: string }
const cache = new Map<string, { at: number; v: Name | null }>();
export const clearNameCache = () => cache.clear();

const lc = (a: string) => a.toLowerCase();
const call = (to: string, data: string) => ({ method: 'eth_call', params: [{ to, data }, 'latest'] });
const dec = <T>(abi: any, fn: string, r?: { result?: unknown }): T | undefined => {
  try { return typeof r?.result === 'string' && r.result.length > 2 ? (decodeFunctionResult({ abi, functionName: fn, data: r.result as `0x${string}` }) as T) : undefined; } catch { return undefined; }
};

async function onChain(read: Reader, chain: ChainId, addrs: string[]): Promise<Record<string, Name | null>> {
  const { registry, reverse, label } = REGISTRY[chain];
  const out: Record<string, Name | null> = Object.fromEntries(addrs.map((a) => [a, null]));
  // 1. Reverse resolvers. 2. Names. 3. Forward resolvers of valid names. 4. Forward addresses. One relay trip each.
  const rnodes = addrs.map((a) => namehash(`${a.slice(2)}.${reverse}`));
  const r1 = await read(chain, rnodes.map((n) => call(registry, encodeFunctionData({ abi: REG, functionName: 'resolver', args: [n] }))));
  const step2 = addrs.map((a, i) => ({ a, node: rnodes[i], res: dec<string>(REG, 'resolver', r1[i]) })).filter((x) => x.res && x.res !== ZERO);
  if (!step2.length) return out;
  const r2 = await read(chain, step2.map((x) => call(x.res!, encodeFunctionData({ abi: RES, functionName: 'name', args: [x.node] }))));
  const step3 = step2.map((x, i) => ({ ...x, name: dec<string>(RES, 'name', r2[i]) })).filter((x) => typeof x.name === 'string' && NAME_RE.test(x.name));
  if (!step3.length) return out;
  const fnodes = step3.map((x) => namehash(x.name!));
  const r3 = await read(chain, fnodes.map((n) => call(registry, encodeFunctionData({ abi: REG, functionName: 'resolver', args: [n] }))));
  const step4 = step3.map((x, i) => ({ ...x, fnode: fnodes[i], fres: dec<string>(REG, 'resolver', r3[i]) })).filter((x) => x.fres && x.fres !== ZERO);
  if (!step4.length) return out;
  const r4 = await read(chain, step4.map((x) => call(x.fres!, encodeFunctionData({ abi: RES, functionName: 'addr', args: [x.fnode] }))));
  step4.forEach((x, i) => { const back = dec<string>(RES, 'addr', r4[i]); if (back && lc(back) === x.a) out[x.a] = { name: x.name!, chain, label }; });
  return out;
}

/** Verified names for these addresses: a Basename (Base) first, else an ENS name (Ethereum). Addresses without one
 *  are absent. Errors on one chain only mean no names from it. */
export async function lookupNames(read: Reader, addresses: string[], chains: ChainId[] = ['base', 'ethereum']): Promise<Record<string, Name>> {
  const now = Date.now();
  const want = [...new Set(addresses.map(lc))].filter((a) => /^0x[0-9a-f]{40}$/.test(a)).slice(0, MAX);
  const result: Record<string, Name> = {};
  const todo = want.filter((a) => { const c = cache.get(a); if (c && now - c.at < TTL) { if (c.v) result[a] = c.v; return false; } return true; });
  if (!todo.length) return result;
  const per = await Promise.all(chains.map((c) => onChain(read, c, todo).catch(() => undefined)));
  for (const a of todo) {
    const hit = per.map((p) => p?.[a]).find(Boolean) ?? null;
    // Cache a miss only when every chain answered, so a failed read is retried next time.
    if (hit || per.every(Boolean)) cache.set(a, { at: now, v: hit });
    if (hit) result[a] = hit;
  }
  return result;
}

/** "vitalik.eth (ENS, checked both ways)" for reports. */
export const nameNote = (n: Name) => `${n.name} (${n.label}, checked both ways)`;

/** A reader over r0's relay that loads the config itself (for screens without one at hand). */
export function appReader(): Reader {
  return async (chain, calls) => {
    const [{ loadConfig }, { relayReader }] = await Promise.all([import('./api.ts'), import('./walletInsight.ts')]);
    return relayReader(await loadConfig())(chain, calls);
  };
}
