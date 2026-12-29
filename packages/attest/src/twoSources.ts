// REVIEW-D: the enclave relay's check reads r0's contracts on Base. Those reads went only through r0's relay, so r0's
// server answered them, and r0 deploys the relay being checked: it could vouch for itself. Each read that the check's
// verdict rests on (eth_call, eth_getCode) is now asked of a public Base node as well, and the two answers must be the
// same. eth_getLogs (only for the compose-diff link) stays on r0's relay: public nodes refuse most log queries.
export type Read = (method: string, params: unknown[]) => Promise<unknown>;

export const TWO_SOURCES_DIFFER = "r0's answer from Base and a public Base node's answer differ";
export const PUBLIC_BASE_RPC = 'https://mainnet.base.org';

/** `primary` (r0's relay) and `second` (a public node) wrapped into one reader that compares what the check relies on. */
export function twoSources(primary: Read, second: Read): Read {
  return async (method, params) => {
    if (method !== 'eth_call' && method !== 'eth_getCode') return primary(method, params);
    const [a, b] = await Promise.all([primary(method, params), second(method, params).catch((e: any) => { throw new Error(`a public Base node did not answer (${String(e?.message ?? e).slice(0, 80)})`); })]);
    if (String(a).toLowerCase() !== String(b).toLowerCase()) throw new Error(TWO_SOURCES_DIFFER);
    return a;
  };
}
/** The `call(to, data)` form the relay check uses, on top of a reader. */
export const callOf = (read: Read) => async (to: string, data: string): Promise<string> => String(await read('eth_call', [{ to, data }, 'latest']));
