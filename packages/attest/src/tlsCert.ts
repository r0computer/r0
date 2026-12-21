// Item 121: r0's own TLS certificates are entries in its public key log (kind tls-cert: the SHA-256 of the
// certificate's DER bytes; the note names the SHA-256 of its public key and its expiry). Anyone can then tell a
// certificate r0 served from one someone else obtained for r0's name (a mis-issuing CA, or a network that passed the
// CA's domain check). Pure code, shared by the gateway, the command line and tests.
import type { Check } from './types.ts';
import type { KeyLogEntry } from './tlog.ts';

export interface CertInfo { certSha256: string; spkiSha256: string; notAfter: string; host: string }

export const TLS_LABEL = "The TLS certificate this computer was given is one r0 logged";
const hex64 = /^[0-9a-f]{64}$/;

/** The key log note for a certificate (at most 120 characters). */
export const certNote = (c: Pick<CertInfo, 'spkiSha256' | 'notAfter'>) => `key ${c.spkiSha256} until ${c.notAfter.slice(0, 10)}`;

/** Checks a certificate (as read on this computer) against verified key log entries. Never a failure: a certificate
 *  renewed minutes ago may not be logged yet, so an unknown one is a warning (strict mode refuses on it). */
export function tlsCertCheck(cert: CertInfo | undefined, entries: KeyLogEntry[], by: string, why?: string, failed = false): Check {
  const base = { id: 'tls-cert', label: TLS_LABEL, by } as const;
  // Review 124: a certificate that could not be read on an HTTPS address is a warning (strict mode refuses), so an
  // attacker cannot switch the check off by breaking only this connection. Skipped only without TLS (local setups).
  if (!cert) return { ...base, status: failed ? 'warn' : 'skip', detail: why ?? 'no TLS connection to check (plain HTTP or a test setup)' };
  if (!hex64.test(cert.certSha256)) return { ...base, status: 'warn', detail: 'the certificate could not be read' };
  const logged = entries.filter((e) => e.kind === 'tls-cert');
  const hit = logged.find((e) => e.value === cert.certSha256);
  if (hit) return { ...base, status: 'pass', detail: `${cert.host}: certificate SHA-256 ${cert.certSha256.slice(0, 16)}… logged ${hit.at}` };
  if (!logged.length) return { ...base, status: 'warn', detail: `r0 has not logged any TLS certificate yet, so the one for ${cert.host} (SHA-256 ${cert.certSha256.slice(0, 16)}…) cannot be checked` };
  return { ...base, status: 'warn', detail: `${cert.host} gave this computer a certificate (SHA-256 ${cert.certSha256}) that is not in r0's key log. Either r0 renewed it in the last few minutes (run again in 15 minutes) or someone else holds a certificate for this name and is between you and r0. Run "r0 certs" to see every certificate issued for it.` };
}

/** One issuance as Cert Spotter's open API (api.certspotter.com/v1/issuances) lists it. */
export interface Issuance { id?: string; cert_sha256: string; pubkey_sha256?: string; not_before?: string; not_after?: string; dns_names?: string[]; revoked?: boolean }
export type IssuanceStatus = 'logged' | 'own-key' | 'expired' | 'not-r0';
export interface JudgedIssuance { cert: string; key?: string; notBefore?: string; notAfter?: string; names?: string[]; status: IssuanceStatus; detail: string }

/** Item 122 (review 124): compares the certificates CT logs hold for r0's name with the tls-cert entries of a verified
 *  key log. logged: r0 logged this certificate. own-key: not logged, but for a public key r0 logged (only r0 can use
 *  it). expired: past its end date (no browser accepts it). not-r0: none of these. There is no "issued before
 *  logging" pass: a mis-issuing CA chooses the start date, and every certificate valid when logging began is logged. */
export function judgeIssuances(list: Issuance[], entries: KeyLogEntry[], now = Date.now()): JudgedIssuance[] {
  const logged = entries.filter((e) => e.kind === 'tls-cert');
  const certs = new Set(logged.map((e) => e.value));
  const keys = new Set(logged.map((e) => /^key ([0-9a-f]{64})\b/.exec(e.note ?? '')?.[1]).filter(Boolean));
  return list.filter((i) => i && typeof i.cert_sha256 === 'string').map((i) => {
    const cert = i.cert_sha256.toLowerCase(), key = typeof i.pubkey_sha256 === 'string' ? i.pubkey_sha256.toLowerCase() : undefined;
    const base = { cert, key, notBefore: i.not_before, notAfter: i.not_after, names: Array.isArray(i.dns_names) ? i.dns_names.filter((n) => typeof n === 'string') : undefined };
    if (certs.has(cert)) { const e = logged.find((x) => x.value === cert)!; return { ...base, status: 'logged' as const, detail: `logged by r0 ${e.at}` }; }
    if (key && keys.has(key)) return { ...base, status: 'own-key' as const, detail: 'not logged, but for a public key r0 logged (only the holder of r0\'s private key can use it)' };
    const na = typeof i.not_after === 'string' ? Date.parse(i.not_after) : NaN;
    if (Number.isFinite(na) && na < now) return { ...base, status: 'expired' as const, detail: 'not in r0\'s key log, but expired (no browser accepts it)' };
    const nb = typeof i.not_before === 'string' ? Date.parse(i.not_before) : NaN;
    const recent = Number.isFinite(nb) && now - nb < 2 * 86400_000;
    return { ...base, status: 'not-r0' as const, detail: 'NOT in r0\'s key log: a certificate for this name that r0 did not log' + (recent ? ' (issued in the last two days: if r0 renewed its certificate, r0 logs it once its web server serves it; run again later)' : '') };
  });
}

/** Review 124: why a CT comparison cannot pass even with no foreign certificate (or undefined when it can). */
export function cannotJudge(judged: JudgedIssuance[], entries: KeyLogEntry[]): string | undefined {
  if (!entries.some((e) => e.kind === 'tls-cert')) return 'r0 has not logged any TLS certificate, so nothing can be judged';
  if (!judged.length) return 'the CT search returned no certificate for this name, not even r0\'s own, so the answer is not trustworthy';
  if (!judged.some((j) => j.status === 'logged' || j.status === 'own-key')) return 'none of the certificates found is r0\'s, so the CT answer does not match the log';
  return undefined;
}
