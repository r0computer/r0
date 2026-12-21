// AMD Key Distribution Service files (VCEK per chip and TCB, product cert chain, CRL) for checking AMD SEV-SNP
// reports. The gateway fetches them for its own checks and, through the relay, for the app (so AMD sees r0's
// server, never the user). Only paths of the exact shapes the verifier asks for are fetched. A VCEK never changes for
// its chip and TCB, so it is kept a week; the chain a day; the CRL an hour.
import fs from 'node:fs';
import path from 'node:path';
import { KDS_BASE, KDS_PATH } from '../../attest/src/dstackSnp.ts';

export type KdsFetcher = (path: string) => Promise<Uint8Array>;

const TTL = (path: string) => (path.endsWith('/crl') ? 3600_000 : path.endsWith('/cert_chain') ? 24 * 3600_000 : 7 * 24 * 3600_000);

/** Files older than their TTL are still served when AMD's service refuses or cannot be reached (it rate-limits with
 *  429): a VCEK never changes for its chip and TCB, the chain changes once in years, and an old CRL is judged by the
 *  verifier itself (its next-update date). Never older than this. */
const STALE_MAX = 30 * 24 * 3600_000;
/** After a refusal (429 or 5xx), no new request to AMD for this long; cached files are served meanwhile. */
const BACKOFF_MS = 60_000;

const fileName = (path: string) => path.replace(/[^A-Za-z0-9]/g, '_').slice(0, 200);

/** One fetcher per gateway process (shared by the listing check, the status watch and the app's route), so a burst
 *  of checks asks AMD once. With `dir`, files are kept on disk too, so a restart does not ask again. */
export function kdsFetcher(fetchImpl: typeof fetch = fetch, now: () => number = Date.now, dir?: string): KdsFetcher {
  const cache = new Map<string, { at: number; body: Uint8Array }>();
  const inflight = new Map<string, Promise<Uint8Array>>();
  let pausedUntil = 0;
  if (dir) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const j = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
      for (const [p, at] of Object.entries(j)) {
        if (typeof at !== 'number' || !KDS_PATH.test(p)) continue;
        try { const body = new Uint8Array(fs.readFileSync(path.join(dir, fileName(p)))); if (body.length && body.length <= 64_000) cache.set(p, { at, body }); } catch { /* gone */ }
      }
    } catch { /* nothing kept yet */ }
  }
  const keep = (p: string, e: { at: number; body: Uint8Array }) => {
    if (cache.size > 512) cache.clear();
    cache.set(p, e);
    if (!dir) return;
    try {
      fs.writeFileSync(path.join(dir, fileName(p)), e.body, { mode: 0o600 });
      fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(Object.fromEntries([...cache].map(([k, v]) => [k, v.at]))), { mode: 0o600 });
    } catch { /* memory cache still works */ }
  };
  return async (p) => {
    if (!KDS_PATH.test(p)) throw new Error('not an AMD key service path r0 asks for');
    const hit = cache.get(p);
    if (hit && now() - hit.at < TTL(p)) return hit.body;
    const stale = () => (hit && now() - hit.at < STALE_MAX ? hit.body : undefined);
    if (now() < pausedUntil) { const s = stale(); if (s) return s; throw new Error('AMD key service unavailable (rate limited, try again in a minute)'); }
    const running = inflight.get(p);
    if (running) return running;
    const job = (async () => {
      let r: Response;
      try { r = await fetchImpl(KDS_BASE + p, { signal: AbortSignal.timeout(20_000) }); } catch (e) { const s = stale(); if (s) return s; throw new Error('AMD key service unavailable (not reachable)'); }
      if (!r.ok) {
        if (r.status === 429 || r.status >= 500) pausedUntil = now() + BACKOFF_MS;
        const s = stale(); if (s) return s;
        throw new Error(`AMD key service unavailable (it returned ${r.status})`);
      }
      const body = new Uint8Array(await r.arrayBuffer());
      if (body.length === 0 || body.length > 64_000) throw new Error('AMD key service sent an unexpected file');
      keep(p, { at: now(), body });
      return body;
    })();
    inflight.set(p, job);
    try { return await job; } finally { inflight.delete(p); }
  };
}
