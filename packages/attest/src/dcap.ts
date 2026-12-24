// Intel DCAP quote verification with the pure-JS dcap-qvl (MIT/Apache-2.0, Phala). Root of trust: Intel SGX Root CA
// embedded in the library. Collateral (TCB info, QE identity, CRLs) is signed by Intel, so it may come from any
// cache (Phala PCCS, our gateway) without adding trust.
import { getCollateral, verify } from '@phala/dcap-qvl';
import { bytesToHex } from './bytes.ts';
import { traced } from './trace.ts';
import { withClockSlack } from './clockSlack.ts';

export const DEFAULT_PCCS = 'https://pccs.phala.network';

export interface DcapResult { ok: boolean; status?: string; advisories: string[]; error?: string }

export type CollateralFetcher = (quote: Uint8Array) => Promise<unknown>;

export function pccsFetcher(pccsUrl = DEFAULT_PCCS): CollateralFetcher {
  return (q) => getCollateral(pccsUrl, q as any);
}

/**
 * Collateral through r0 (the app and CLI use this): the quote goes to r0's gateway inside OHTTP, the gateway fetches
 * Intel's collateral from the PCCS cache (and keeps it per platform for an hour). PCCS sees r0's server, never the
 * user's IP. The collateral is signed by Intel and checked here, so r0 can withhold it but not forge it.
 */
export function relayedFetcher(call: (quoteHex: string) => Promise<{ status: number; data: any }>): CollateralFetcher {
  return async (q) => {
    const r = await call(bytesToHex(q));
    if (r.status !== 200 || !r.data?.collateral) throw new Error(r.data?.error ?? `collateral unavailable (status ${r.status})`);
    return r.data.collateral;
  };
}

/** The platform a quote comes from: its PCK certificate chain (the gateway caches collateral by the same key). */
export function platformKey(q: Uint8Array): string {
  const pems = new TextDecoder('latin1').decode(q).match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  return pems.length ? pems.join('') : bytesToHex(q);
}

/** U5: within one check, quotes from the same platform (the model quote and its deploy-log quote) share one collateral
 *  fetch instead of two relay round trips one after the other. Collateral is Intel-signed and checked per quote. */
export function perPlatform(f: CollateralFetcher): CollateralFetcher {
  const seen = new Map<string, Promise<unknown>>();
  return (q) => {
    const k = platformKey(q);
    let p = seen.get(k);
    if (!p) { p = Promise.resolve(f(q)); seen.set(k, p); p.catch(() => seen.delete(k)); }
    return p;
  };
}

export async function verifyDcap(quote: Uint8Array, fetchCollateral: CollateralFetcher, nowSecs = Date.now() / 1000): Promise<DcapResult & { collateral?: unknown }> {
  let collateral: unknown;
  try {
    collateral = await traced('collateral', Promise.resolve(fetchCollateral(quote)));
  } catch (e: any) {
    return { ok: false, advisories: [], error: `could not fetch Intel collateral: ${e?.message ?? e}` };
  }
  // SA-clock: a CRL or TCB statement dated after this device's clock is checked once more with the clock 24 h ahead.
  return withClockSlack(async (t) => verifyDcapAt(quote, collateral, t), (r) => (r.ok ? undefined : r.error ?? 'failed'), nowSecs);
}

function verifyDcapAt(quote: Uint8Array, collateral: unknown, nowSecs: number): DcapResult & { collateral?: unknown } {
  try {
    const t0 = performance.now();
    const r: any = verify(quote as any, collateral as any, nowSecs);
    const t = (globalThis as any).__r0trace; if (Array.isArray(t)) t.push({ label: 'cpu dcap verify', start: Math.round(t0), end: Math.round(performance.now()) });
    return { ok: true, status: r.status, advisories: r.advisory_ids ?? [], collateral };
  } catch (e: any) {
    return { ok: false, advisories: [], error: String(e?.message ?? e), collateral };
  }
}
