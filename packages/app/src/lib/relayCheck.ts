// PHALA-relay: the device's check of the enclave relay (loaded only when the enclave relay is chosen). The key log and
// the reads on Base go through r0's own relay: they are part of the check, so they cannot wait for it. r0 already saw
// this device's address when the app was opened; the messages themselves wait until the check has passed.
import type { Config } from './api.ts';
import { checkRelayEnclave, type RelayCheck } from '../../../attest/src/relayEnclave.ts';
import { relayedFetcher } from '../../../attest/src/dcap.ts';

export async function checkEnclaveRelay(c: Config, o: { fetchImpl?: typeof fetch; allowSimulated?: boolean } = {}): Promise<RelayCheck> {
  const [{ ohttp }, { ohttpJson }, { keyLogCheck, lastKeyLog }] = await Promise.all([import('./api.ts'), import('../../../attest/src/client.ts'), import('./keyLog.ts')]);
  const viaR0 = ohttp(c, true, true);
  const kl = await keyLogCheck(c, false, true);
  const entries = lastKeyLog()?.entries;
  const logged = kl.status === 'fail' || !entries ? undefined : entries.filter((e) => e.kind === 'relay-compose').map((e) => e.value);
  const call = async (to: string, data: string): Promise<string> => {
    const r = await ohttpJson<{ results?: { result?: unknown; error?: string }[]; error?: string }>(viaR0, 'POST', '/chain/read', { chain: 'base', calls: [{ method: 'eth_call', params: [{ to, data }, 'latest'] }] });
    const x = r.data?.results?.[0];
    if (r.status !== 200 || !x || x.error !== undefined) throw new Error(x?.error ?? r.data?.error ?? `status ${r.status}`);
    return String(x.result);
  };
  const read = async (method: string, params: unknown[]): Promise<any> => {
    const r = await ohttpJson<{ results?: { result?: unknown; error?: string }[]; error?: string }>(viaR0, 'POST', '/chain/read', { chain: 'base', calls: [{ method, params }] });
    const x = r.data?.results?.[0];
    if (r.status !== 200 || !x || x.error !== undefined) throw new Error(x?.error ?? r.data?.error ?? `status ${r.status}`);
    return x.result;
  };
  // A web page goes through Phala's gateway and cannot see which certificate it got, so there is no connKey here.
  return checkRelayEnclave({
    info: c.enclaveRelay!, logged, call, read, fetchImpl: o.fetchImpl,
    fetchCollateral: relayedFetcher((quote) => ohttpJson(viaR0, 'POST', '/attest/collateral', { quote })),
    // Demo builds only (the local simulator has no hardware); a release build never accepts a simulated relay.
    allowSimulated: o.allowSimulated ?? (c.mode === 'demo' && import.meta.env?.VITE_R0_RELAY_SIMULATED === '1'),
  });
}
