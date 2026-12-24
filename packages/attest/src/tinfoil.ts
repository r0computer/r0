// Second provider: Tinfoil. Its inference router runs in a confidential VM (AMD SEV-SNP or Intel TDX) whose code
// release is published with signed build provenance. The browser checks, for a fresh nonce:
//   1. the attestation document is well formed and answers this nonce,
//   2. the code release is signed (Sigstore transparency log),
//   3. the hardware quote is signed by the CPU vendor,
//   4. the measured VM matches that signed release and endorses the HPKE keys we encrypt to.
// Only then is a message sealed (EHBP, hybrid X-Wing preferred) to the endorsed key.
import { throwingWithClockSlack, noteClockOnDateErrors } from './clockSlack.ts';
import { Verifier, VerificationError, CRYPTO_MATERIAL_ID_HPKE_PQ, KEY_MLKEM768_X25519_HPKE_V1_FORMAT, CRYPTO_MATERIAL_ID_HPKE, KEY_X25519_HPKE_V1_FORMAT, fromHex } from '@r0computer/verifier';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from './bytes.ts';
import { summarize, type Check, type VerificationResult } from './types.ts';
import { parseSnpPlatform, describeSnp, amdVerdict, type SnpPlatform } from './snp.ts';

export const TINFOIL_PROVIDER = 'tinfoil';
/** The router's code repository: the only release this client accepts. */
export const TINFOIL_ROUTER_REPO = 'tinfoilsh/confidential-model-router';
/** Hosts the gateway may forward to (the header naming the router comes from the page). */
export const TINFOIL_HOST_RE = /^(inference|router-[0-9]{1,3})\.tinfoil\.sh$/;

const BY = 'your device';
const LABELS: Record<string, string> = {
  envelope: 'The attestation document is well formed and answers your fresh nonce',
  provenance: 'The router code release is signed and logged in the public Sigstore transparency log',
  quote: 'The hardware quote is signed by the CPU vendor (AMD SEV-SNP or Intel TDX)',
  policy: 'The measured VM matches that signed release and endorses the key your message is encrypted to',
};

let verifier: Promise<Verifier> | undefined;
const getVerifier = () => (verifier ??= Verifier.create());

export interface TinfoilReport { host: string; document: string /* the raw document, utf-8 JSON */ }

export async function verifyTinfoilDocument(rep: TinfoilReport, nonceHex: string, model: string, at?: Date): Promise<VerificationResult> {
  const now = new Date();
  const base = { provider: TINFOIL_PROVIDER, model, nonce: nonceHex, verifiedAt: now.toISOString() };
  const nowSecs = now.getTime() / 1000;
  const checks: Check[] = [];
  if (!rep || typeof rep.document !== 'string' || typeof rep.host !== 'string') {
    checks.push({ id: 'envelope', label: LABELS.envelope, status: 'fail', detail: 'no attestation document', by: BY });
    return { ...base, state: 'failed', checks, summary: 'No attestation document: nothing was sent' };
  }
  const host = TINFOIL_HOST_RE.test(rep.host) ? rep.host : '';
  checks.push({ id: 'host', label: 'The router host is one of Tinfoil\'s', status: host ? 'pass' : 'fail', detail: rep.host.slice(0, 80), by: BY });
  const doc = new TextEncoder().encode(rep.document);
  let facts: any;
  let report: any;
  try {
    const v = await getVerifier();
    const pin = { repo: TINFOIL_ROUTER_REPO, project: TINFOIL_ROUTER_REPO };
    // SA-clock: checked now on this device, a document dated after the device clock is checked once more 24 h ahead.
    report = at ? await v.verifyV3At(doc, fromHex(nonceHex), pin, at)
      : await throwingWithClockSlack((t) => (t === nowSecs ? v.verifyV3(doc, fromHex(nonceHex), pin) : v.verifyV3At(doc, fromHex(nonceHex), pin, new Date(t * 1000))), nowSecs);
    facts = report.verifiedFacts;
  } catch (e: any) {
    report = e instanceof VerificationError ? e.report : undefined;
    if (!report) checks.push({ id: 'envelope', label: LABELS.envelope, status: 'fail', detail: String(e?.message ?? e).slice(0, 200), by: BY });
  }
  for (const s of report?.steps ?? []) {
    checks.push({ id: s.layer, label: LABELS[s.layer] ?? s.layer, status: s.status === 'passed' ? 'pass' : s.status === 'failed' ? 'fail' : 'skip', detail: s.message, by: BY });
  }
  // Platform versions (AMD SEV-SNP firmware and TCB) from the CPU report, once the vendor signature on it verified.
  let snp: SnpPlatform | undefined;
  const qc = checks.find((c) => c.id === 'quote');
  if (qc?.status === 'pass') {
    try {
      const ev = JSON.parse(rep.document)?.cpu_evidence;
      if (typeof ev?.format === 'string' && ev.format.includes('sev-snp-report') && typeof ev.report_base64 === 'string') {
        snp = parseSnpPlatform(Uint8Array.from(atob(ev.report_base64), (ch) => ch.charCodeAt(0)));
        if (snp) qc.detail = `${qc.detail ? qc.detail + '; ' : ''}${describeSnp(snp)}`;
      }
    } catch { snp = undefined; }
  }
  // r0's own floor for the AMD platform (known attacks with a fix a report can show), not only the provider's policy.
  let amdOpen: string[] | undefined;
  const AMD_LABEL = 'AMD platform fixes for known SEV-SNP attacks';
  if (snp) {
    const a = amdVerdict(snp);
    amdOpen = a.open;
    checks.push({ id: 'amd', label: AMD_LABEL, status: a.status, detail: a.detail, by: BY });
  } else if (qc?.status === 'pass' && facts?.enclaveMeasurement?.platform === 'sev-snp') {
    // Review 92a: an SEV-SNP report r0 could not read must not lose the floor silently.
    checks.push({ id: 'amd', label: AMD_LABEL, status: 'warn', detail: 'could not read the platform versions from the report, so r0 cannot say which known attacks are fixed', by: BY });
  }
  const pq = facts?.cryptoMaterialData(CRYPTO_MATERIAL_ID_HPKE_PQ, KEY_MLKEM768_X25519_HPKE_V1_FORMAT) as string | undefined;
  const classic = facts?.cryptoMaterialData(CRYPTO_MATERIAL_ID_HPKE, KEY_X25519_HPKE_V1_FORMAT) as string | undefined;
  if (facts) {
    checks.push({ id: 'pq', label: 'The endorsed encryption key is hybrid post-quantum (X25519 + ML-KEM-768)', status: pq ? 'pass' : 'warn', detail: pq ? undefined : 'only an X25519 key is endorsed', by: BY });
  }
  if (!at) noteClockOnDateErrors(checks); // SA-clock
  const state = facts ? summarize(checks) : 'failed';
  const m = facts?.enclaveMeasurement;
  const platform = m?.platform === 'tdx' ? 'Intel TDX' : m?.platform === 'sev-snp' ? 'AMD SEV-SNP' : String(m?.platform ?? '');
  const json = facts?.toJSON?.() ?? {};
  const regs = json.enclave_measurement ? Object.entries(json.enclave_measurement).filter(([k]) => k !== 'platform').map(([, v]) => String(v)) : [];
  return {
    ...base, state, checks,
    summary: state === 'failed' ? 'Enclave verification failed: nothing was sent' : `${state === 'degraded' ? 'Partly verified' : 'Verified'}: ${platform} enclave running router ${facts.codeTag}`,
    ...(facts ? {
      identity: {
        provider: TINFOIL_PROVIDER, model, teeType: `${platform} (router; model enclaves behind it)`,
        rtmr: regs,
        measurement: regs.length === 1 ? regs[0] : bytesToHex(sha256(new TextEncoder().encode(regs.join('')))),
        e2eeKey: pq ?? classic,
        e2eeKem: pq ? 'xwing' : 'x25519',
        host,
        quoteHash: bytesToHex(sha256(doc)),
        codeRefs: [{ commit: facts.codeDigest, file: `${TINFOIL_ROUTER_REPO}@${facts.codeTag}`, fileSha256: facts.codeDigest, services: ['router'] }],
        freshUntil: facts.freshnessExpiresAt?.toISOString(),
        ...(snp ? { snpPlatform: { ...snp, ...(amdOpen ? { amdOpen } : {}) } } : {}),
      },
    } : {}),
  };
}
