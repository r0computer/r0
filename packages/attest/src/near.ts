// Verifier for NEAR AI Cloud attestation reports (dstack CVMs on Intel TDX + NVIDIA confidential GPUs).
// Report: GET https://cloud-api.near.ai/v1/attestation/report?model=<id>&signing_algo=ed25519&nonce=<64 hex>
import { checkWeights, composeRepoOf, deployedFiles, weightsIn, type FetchComposeFile } from './weightsPin.ts';
import { noteClockOnDateErrors, throwingWithClockSlack } from './clockSlack.ts';
import { ed25519 } from '@noble/curves/ed25519.js';
import { engineAdvisoryCheck } from './engineAdvisories.ts';
import { auditAppConfig, composeAuditCheck } from './composeAudit.ts';
import { enginesInCompose, enginesInDeployLog, engineCheck, operatorCheck, type Engine, type EngineBlock } from './enginePolicy.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, randomBytes, enc } from './bytes.ts';
import { parseTdxQuote, tdxModule, describeTdxModule, type TdReport } from './tdx.ts';
import { verifyChutesModel } from './chutes.ts';
import { verifyChutesDirect, CHUTES_PROVIDER } from './chutesDirect.ts';
import { deployLogOf } from './deployLog.ts';
import { traced } from './trace.ts';
import { replayRtmrs, rtmr3Events, sha256Hex, type DstackEvent } from './dstack.ts';
import { verifyDcap, type CollateralFetcher } from './dcap.ts';
import { parseKeyConfig } from './ohttp.ts';
import { parseDstackSnp, snpFields, mrConfigHostData, parseMrConfig, launchInputs, expectedLaunchMeasurement, kdsPaths, policyAllowsDebug, policyAllowsMigration } from './dstackSnp.ts';
import { parseSnpPlatform, describeSnp, amdVerdict } from './snp.ts';
import { summarize, type Check, type EnclaveIdentity, type IntelTcb, type VerificationResult } from './types.ts';
import { tcbEvaluation, describeIntelTcb, advisoryLinks } from './intelTcb.ts';

export const NEAR_API = 'https://cloud-api.near.ai';

export interface GpuVerdict { ok: boolean; detail: string; by: string; warn?: boolean; firmware?: GpuFirmware[] }
/** Per-GPU firmware from NVIDIA's signed result (only set when the result verified). */
export interface GpuFirmware { gpu: string; model?: string; driver?: string; vbios?: string }
export type GpuVerifier = (nvidiaPayload: string, nonce: string) => Promise<GpuVerdict>;

export interface NearVerifyOptions {
  nonce: string;                         // 64 hex chars we chose
  model: string;
  fetchCollateral: CollateralFetcher;
  verifyGpu?: GpuVerifier;               // e.g. NVIDIA NRAS via the r0 gateway; omitted => GPU check is "warn"
  /** measurements (sha256 identity) previously anchored in the r0 onchain registry */
  knownMeasurements?: Set<string>;
  /** Name of the public chain those records are on (MAIN1: Base mainnet). Default "Base Sepolia". */
  registryChain?: string;
  now?: number;                          // seconds, for tests with recorded quotes
  allowOutdatedTcb?: boolean;            // recorded fixtures: tolerate collateral expiry
  /** r0's emergency list of blocked inference builds (served by the gateway); undefined = could not be loaded. */
  engineBlocks?: EngineBlock[];
  /** AMD Key Distribution Service files by path (see kdsPaths), for models on AMD SEV-SNP. The app fetches them
   *  through r0's relay; without it an AMD report cannot be checked. */
  fetchAmd?: (path: string) => Promise<Uint8Array>;
  /** U-identity-a: a deployed compose file by repository, commit and path (through r0's gateway). The file is accepted
   *  only when its SHA-256 equals the one the enclave signed in its deploy log. Omitted: only the boot compose is read. */
  fetchComposeFile?: FetchComposeFile;
}

/** Why a report has no model attestation r0 can check, in one plain sentence. */
export function unreadableReason(ma: any): string {
  if (!ma) return 'no model_attestations in report (model may not run in a TEE)';
  if (typeof ma.provider === 'string' && ma.provider) return `the model runs at another provider (${String(ma.provider).slice(0, 32)}) whose evidence format r0 cannot check yet`;
  if (typeof ma.dstack_attestation === 'string' && ma.dstack_attestation) return "the report uses the provider's newer attestation format (dstack_attestation), which r0 cannot check yet";
  return 'the model attestation has no Intel quote';
}

export function newNonce(): string { return bytesToHex(randomBytes(32)); }

export function nearReportUrl(model: string, nonce: string, base = NEAR_API): string {
  return `${base}/v1/attestation/report?model=${encodeURIComponent(model)}&signing_algo=ed25519&nonce=${nonce}`;
}

const BY = 'your device';

export function identityMeasurement(mrTd: string, rtmr: string[], composeHash: string): string {
  return bytesToHex(sha256(enc.encode([mrTd, rtmr[0], rtmr[1], rtmr[2], composeHash].join(':'))));
}

/** U-speed: start fetching the compose files of the report's deploy log (unverified input: only names what to fetch). */
function prefetchCompose(ma: any, o: NearVerifyOptions): Map<string, Promise<Uint8Array>> {
  const early = new Map<string, Promise<Uint8Array>>();
  try {
    const cm = ma.compose_manager_attestation, app = ma.info?.tcb_info?.app_compose;
    if (!o.fetchComposeFile || !cm?.quote || !Array.isArray(cm.actions) || typeof app !== 'string') return early;
    const boot = JSON.parse(app)?.docker_compose_file;
    const repo = typeof boot === 'string' ? composeRepoOf(boot) : undefined;
    if (!repo || weightsIn(boot, o.model)) return early; // the boot compose names the weights: nothing to read
    for (const f of deployedFiles(cm.actions)) { const p = o.fetchComposeFile(repo, f.commit, f.file, f.fileSha256); p.catch(() => {}); early.set(`${repo}:${f.commit}:${f.file}`, p); }
  } catch { /* not readable: the check fetches what it needs itself */ }
  return early;
}

export async function verifyNearReport(report: any, o: NearVerifyOptions): Promise<VerificationResult> {
  const checks: Check[] = [];
  const add = (id: string, label: string, status: Check['status'], detail?: string, by = BY) => checks.push({ id, label, status, detail, by });
  const done = (identity?: EnclaveIdentity): VerificationResult => {
    if (o.now === undefined) noteClockOnDateErrors(checks); // SA-clock: a wrong device clock is named, not read as a bad enclave
    const state = summarize(checks);
    return {
      state, provider: 'near-ai', model: o.model, nonce: o.nonce, verifiedAt: new Date().toISOString(), checks, identity,
      summary: state === 'verified' ? 'Verified: running in a hardware enclave' : state === 'degraded' ? 'Partly verified (see details)' : 'Verification failed: nothing was sent',
    };
  };

  // Steps shared by the Intel TDX and the AMD SEV-SNP path.
  const ohttpStep = (ma: any, key: string): string | undefined => {
    const oa = ma.ohttp_attestation;
    if (!(oa?.key_config && oa?.signature)) { add('ohttp-key', 'Enclave Oblivious-HTTP key is signed by the bound key', 'warn', 'no ohttp_attestation in report'); return undefined; }
    let ok = false;
    try { ok = oa.signing_key?.toLowerCase() === key && ed25519.verify(hexToBytes(oa.signature), hexToBytes(oa.key_config), hexToBytes(key)); } catch { ok = false; }
    try { parseKeyConfig(hexToBytes(oa.key_config)); } catch { ok = false; }
    add('ohttp-key', 'Enclave Oblivious-HTTP key is signed by the bound key', ok ? 'pass' : 'fail', `OHTTP key config ${String(oa.key_config).slice(0, 20)}…`);
    return ok ? oa.key_config : undefined;
  };
  const policySteps = (engines: Engine[], containers: ReturnType<typeof auditAppConfig>) => {
    checks.push(engineCheck(engines, o.engineBlocks, BY, o.model));
    checks.push(engineAdvisoryCheck(engines, BY));
    checks.push(composeAuditCheck(containers, BY));
    checks.push(operatorCheck('NEAR AI', BY));
  };
  /** Intel's signature over a TDX quote, the TCB verdict, debug bit and TDX module. undefined = failed (check added). */
  const intelStep = async (quote: Uint8Array): Promise<{ td: TdReport; intelTcb: IntelTcb; module: ReturnType<typeof tdxModule> } | undefined> => {
    const dcap = await verifyDcap(quote, o.fetchCollateral, o.now);
    let intelTcb: IntelTcb;
    if (dcap.ok) {
      const good = dcap.status === 'UpToDate';
      intelTcb = { status: String(dcap.status), advisories: dcap.advisories.filter((a) => typeof a === 'string').slice(0, 50), ...tcbEvaluation(dcap.collateral) };
      add('intel', 'Hardware quote is signed by Intel (TDX, chain to Intel root CA)', good ? 'pass' : 'warn', describeIntelTcb(intelTcb));
      const links = advisoryLinks(intelTcb.advisories);
      if (links.length) checks.at(-1)!.links = links;
    } else if (o.allowOutdatedTcb && /expired|not yet valid|nextUpdate|TCB/i.test(dcap.error ?? '')) {
      intelTcb = { status: 'unknown', advisories: [] };
      add('intel', 'Hardware quote is signed by Intel (TDX, chain to Intel root CA)', 'warn', `recorded quote, collateral time check skipped: ${dcap.error}`);
    } else {
      add('intel', 'Hardware quote is signed by Intel (TDX, chain to Intel root CA)', 'fail', dcap.error);
      return undefined;
    }
    let td: TdReport;
    try { td = parseTdxQuote(quote); } catch (e: any) { add('quote', 'Quote parses as Intel TDX', 'fail', e.message); return undefined; }
    add('debug', 'Enclave is not in debug mode', td.debug ? 'fail' : 'pass', `td_attributes ${td.tdAttributes}`);
    // Which TDX module ran it (Intel's TCB status above already judges whether that version is up to date).
    const module = tdxModule(td);
    const ic = checks.find((c) => c.id === 'intel');
    if (ic && ic.status !== 'fail') ic.detail = `${ic.detail}; ${describeTdxModule(module)}`;
    return { td, intelTcb: intelTcb.status === 'unknown' ? (undefined as any) : intelTcb, module };
  };
  /** U5: NVIDIA's check is the slowest leg (upload + NVIDIA's own time), so it starts as soon as the report is here and
   *  runs while Intel's or AMD's signature is checked. Only started when the evidence names our nonce; gpuStep records it. */
  type GpuOutcome = { g?: Awaited<ReturnType<NonNullable<NearVerifyOptions['verifyGpu']>>>; error?: string };
  const gpuEarly = new Map<any, Promise<GpuOutcome>>();
  const startGpu = (ma: any, expectedNonce = o.nonce): void => {
    if (!o.verifyGpu || typeof ma?.nvidia_payload !== 'string') return;
    let n: unknown;
    try { n = JSON.parse(ma.nvidia_payload)?.nonce; } catch { return; }
    if (typeof n !== 'string' || n.toLowerCase() !== expectedNonce.toLowerCase()) return;
    gpuEarly.set(ma, traced('gpu', o.verifyGpu(ma.nvidia_payload, expectedNonce)).then((g) => ({ g }), (e: any) => ({ error: String(e?.message ?? e) })));
  };
  const gpuStep = async (ma: any, expectedNonce = o.nonce): Promise<{ gpuCount?: number; gpuFirmware?: GpuFirmware[] }> => {
    let gpuCount: number | undefined;
    let gpuFirmware: GpuFirmware[] | undefined;
    if (!ma.nvidia_payload) { add('gpu-nonce', 'GPU evidence was produced for our nonce', 'fail', 'no nvidia_payload'); return {}; }
    let p: any;
    try { p = JSON.parse(ma.nvidia_payload); } catch { p = null; }
    gpuCount = p?.evidence_list?.length;
    const nonceOk = typeof p?.nonce === 'string' && p.nonce.toLowerCase() === expectedNonce.toLowerCase();
    add('gpu-nonce', 'GPU evidence was produced for our nonce', nonceOk ? 'pass' : 'fail', `${gpuCount ?? 0} x ${p?.arch ?? '?'}`);
    if (o.verifyGpu && nonceOk) {
      const early = gpuEarly.get(ma);
      const out: GpuOutcome = early ? await early : await traced('gpu', o.verifyGpu(ma.nvidia_payload, expectedNonce)).then((g) => ({ g }), (e: any) => ({ error: String(e?.message ?? e) }));
      if (out.g) {
        const g = out.g;
        add('gpu', 'GPUs are genuine NVIDIA confidential-computing GPUs', g.ok ? (g.warn ? 'warn' : 'pass') : 'fail', g.detail, g.by);
        if (g.ok && g.firmware?.length) gpuFirmware = g.firmware;
      } else {
        add('gpu', 'GPUs are genuine NVIDIA confidential-computing GPUs', 'warn', `GPUs could not be checked: ${out.error}`, 'NVIDIA NRAS');
      }
    } else if (nonceOk) {
      add('gpu', 'GPUs are genuine NVIDIA confidential-computing GPUs', 'warn', 'GPU evidence not checked in this build', 'nobody');
    }
    return { gpuCount, gpuFirmware };
  };
  /** Freshness and key binding: report_data = ed25519 key (32) || our nonce (32). Returns the key, or undefined if the report is not ed25519. */
  const bindStep = (ma: any, reportDataHex: string): { key?: string; bound: boolean } => {
    const key = String(ma.signing_public_key ?? ma.signing_address ?? '').replace(/^0x/, '').toLowerCase();
    if (ma.signing_algo !== 'ed25519' || key.length !== 64) {
      add('binding', 'Encryption key is bound to this enclave and to our fresh nonce', 'fail', `expected ed25519 report, got ${ma.signing_algo}`);
      return { bound: false };
    }
    add('fresh', 'Quote was generated just now for this request (our random nonce)', reportDataHex.slice(64) === o.nonce.toLowerCase() ? 'pass' : 'fail', `nonce ${o.nonce.slice(0, 16)}…`);
    const bound = reportDataHex.slice(0, 64) === key;
    add('binding', 'Your messages are encrypted to a key that only this enclave holds (key is in the signed quote)', bound ? 'pass' : 'fail', `ed25519 ${key.slice(0, 16)}…`);
    return { key, bound };
  };

  // P6b: a model reached directly at the second TEE provider (wrapped evidence of one instance).
  if (report?.provider === CHUTES_PROVIDER && report?.evidence && !report?.model_attestations) return verifyChutesDirect(report, o, { add, done, intelStep, policySteps, gpuStep, checks });
  const ma: any = Array.isArray(report?.model_attestations) ? report.model_attestations.find((m: any) => m.model_name === o.model) ?? report.model_attestations[0] : undefined;
  if (ma?.provider === 'chutes' && typeof ma.quote_b64 === 'string') return verifyChutesModel(ma, o, { add, done, intelStep, policySteps, gpuStep, checks });
  if (!ma || (!ma.intel_quote && !(typeof ma.dstack_attestation === 'string' && ma.dstack_attestation && !ma.provider))) {
    add('report', 'Provider returned an enclave report for this model', 'fail', report?.error?.message ?? unreadableReason(ma));
    return done();
  }
  add('report', 'Provider returned an enclave report for this model', ma.model_name === o.model ? 'pass' : 'fail', `model_name = ${ma.model_name}`);
  startGpu(ma);
  if (!ma.intel_quote) return verifySnpModel(ma, o, { add, done, ohttpStep, policySteps, gpuStep, bindStep });

  // U-speed: the deployed compose files the weights check may read are fetched now, beside the quote checks, not after
  // them (about 1.5 s on a phone). What to fetch is read from the report before it is verified; nothing fetched here
  // counts until the check looks it up under the verified repository and its SHA-256 matches the verified deploy log.
  const early = prefetchCompose(ma, o);

  // 1. Intel signature over the quote
  const quote = hexToBytes(ma.intel_quote);
  const it = await intelStep(quote);
  if (!it) return done();
  const { td, intelTcb, module } = it;

  // 2. Freshness + key binding, 3. OHTTP encrypt-to key signed by the bound key
  const { key, bound } = bindStep(ma, td.reportData);
  if (!key) return done();
  const ohttpKeyConfig = ohttpStep(ma, key);

  // 4. Measured boot + app identity
  const ti = ma.info?.tcb_info ?? {};
  const events: DstackEvent[] = Array.isArray(ti.event_log) ? ti.event_log : JSON.parse(ma.event_log ?? '[]');
  let composeHash = '';
  const engines: Engine[] = [];
  let containers: ReturnType<typeof auditAppConfig>;
  let bootCompose: string | undefined, logActions: unknown[] | undefined; // U-identity-a
  let instanceKey = '';
  try {
    const r = replayRtmrs(events);
    const quoteR = [td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3];
    const okR = r.every((x, i) => x === quoteR[i]);
    const rt = rtmr3Events(events); // throws (eventlog fails below) on a bad digest or a repeated boot event
    add('eventlog', 'Boot event log replays to the measured registers in the quote', okR ? 'pass' : 'fail');
    // Review 146: the enclave instance, from boot events that replayed to the quote (not the raw RTMR3, which runtime events change).
    if (okR && rt['instance-id']) instanceKey = `${rt['app-id'] ?? ''}:${rt['instance-id']}`;
    composeHash = rt['compose-hash'] ?? '';
    const appCompose = typeof ti.app_compose === 'string' ? ti.app_compose : '';
    add('compose', 'App configuration (docker compose) matches the measured hash', appCompose && sha256Hex(appCompose) === composeHash ? 'pass' : 'fail', `compose ${composeHash.slice(0, 16)}…`);
    if (ti.mrtd && ti.mrtd !== td.mrTd) add('mrtd', 'Reported MRTD matches quote', 'fail');
    if (appCompose && sha256Hex(appCompose) === composeHash) {
      try {
        const c = JSON.parse(appCompose);
        if (typeof c.docker_compose_file === 'string') {
          engines.push(...enginesInCompose(c.docker_compose_file));
          containers = auditAppConfig(c);
          bootCompose = c.docker_compose_file;
        }
      } catch { /* not JSON: no engines named */ }
    }
  } catch (e: any) {
    add('eventlog', 'Boot event log replays to the measured registers in the quote', 'fail', e.message);
  }

  // 5. Deployed code (compose-manager action log), bound in its own quote with our nonce
  const cm = ma.compose_manager_attestation;
  let codeRefs: EnclaveIdentity['codeRefs'];
  let deployLog: EnclaveIdentity['deployLog'];
  const bootRepo = bootCompose ? composeRepoOf(bootCompose) : undefined;
  // U-speed: looked up under the verified repository only (prefetched at the start; see early)
  const fetchComposeFile: FetchComposeFile | undefined = o.fetchComposeFile && ((r, c, f, h) => early.get(`${r}:${c}:${f}`) ?? o.fetchComposeFile!(r, c, f, h));
  if (cm?.quote && Array.isArray(cm.actions)) {
    const sorted = (v: any): any => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
    const ah = sha256Hex(JSON.stringify(sorted(cm.actions)));
    let ok = ah === cm.actions_hash;
    let detail = `${cm.actions.length} deploy actions`;
    try {
      const cq = hexToBytes(cm.quote);
      const ctd = parseTdxQuote(cq);
      ok = ok && ctd.reportData === ah + o.nonce.toLowerCase();
      // Review 146: the deploy log quote must come from the same TD as the model quote: every field of the TD report
      // except report data (firmware, kernel and boot registers, configuration, owner, attributes incl. debug, module).
      // MRTD and RTMR3 alone are not enough: a TD with another kernel can replay RTMR3's events.
      const differ = (['mrSeam', 'mrTd', 'mrConfigId', 'mrOwner', 'mrOwnerConfig', 'rtmr0', 'rtmr1', 'rtmr2', 'rtmr3', 'tdAttributes', 'teeTcbSvn', 'teeTcbSvn2', 'mrServiceTd'] as const).filter((k) => ctd[k] !== td[k]);
      if (differ.length) { ok = false; detail += `; the deploy log quote is from a different TD (${differ.join(', ')})`; }
      if (ctd.debug) { ok = false; detail += '; the deploy log quote comes from an enclave in debug mode'; }
      const d2 = await verifyDcap(cq, o.fetchCollateral, o.now);
      if (!d2.ok && !o.allowOutdatedTcb) { ok = false; detail += `; quote: ${d2.error}`; }
    } catch (e: any) { ok = false; detail += `; ${e.message}`; }
    add('code', 'Log of deployed model containers is attested (same enclave, our nonce)', ok ? 'pass' : 'fail', detail);
    if (ok) { engines.push(...enginesInDeployLog(cm.actions)); if (instanceKey) deployLog = deployLogOf(instanceKey, cm.actions); logActions = cm.actions; }
    codeRefs = cm.actions.slice(-5).map((a: any) => ({ commit: a.commit, file: a.file, fileSha256: a.file_sha256, services: a.services }));
  } else {
    add('code', 'Log of deployed model containers is attested (same enclave, our nonce)', 'warn', 'not provided');
  }

  // 6. Inference software policy (only from attested data: the measured compose file, the attested deploy log)
  policySteps(engines, containers);
  // U-identity-a: which weights are served under this name (boot-measured compose, or files of the signed deploy log)
  checks.push(await checkWeights(o.model, { boot: bootCompose, repo: bootRepo, actions: logActions, fetchFile: fetchComposeFile }));

  // 7. GPU
  const { gpuCount, gpuFirmware } = await gpuStep(ma);

  const measurement = identityMeasurement(td.mrTd, [td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3], composeHash);
  if (o.knownMeasurements) {
    const on = o.registryChain ?? 'Base Sepolia', known = o.knownMeasurements.has(measurement);
    add('registry', `Enclave identity is recorded in the r0 registry on ${on}`, known ? 'pass' : 'skip',
      known ? undefined : `not recorded on ${on} yet (new deployment; r0 records new measurements within six hours)`, `r0's list of ${on} records`);
  }

  return done({
    provider: 'near-ai', model: o.model, teeType: 'Intel TDX + NVIDIA confidential GPU',
    mrTd: td.mrTd, rtmr: [td.rtmr0, td.rtmr1, td.rtmr2, td.rtmr3], composeHash, appId: ma.info?.app_id, osImageHash: ma.info?.os_image_hash,
    measurement, signingKey: key, e2eeKey: bound ? key : undefined, signingAddress: ma.signing_address, ohttpKeyConfig,
    quoteHash: bytesToHex(sha256(quote)), gpuCount, gpuFirmware, tdxModule: module, intelTcb, codeRefs, deployLog, engines: engines.length ? engines : undefined,
  });
}

/** ecdsa helper: address = keccak256(uncompressed pubkey without 0x04)[12:] */
export function ethAddressFromPubkey(pub64hex: string): string {
  return '0x' + bytesToHex(keccak_256(hexToBytes(pub64hex)).subarray(12));
}

export interface SharedSteps {
  add: (id: string, label: string, status: Check['status'], detail?: string, by?: string) => void;
  done: (identity?: EnclaveIdentity) => VerificationResult;
  ohttpStep: (ma: any, key: string) => string | undefined;
  policySteps: (engines: Engine[], containers: ReturnType<typeof auditAppConfig>) => void;
  gpuStep: (ma: any) => Promise<{ gpuCount?: number; gpuFirmware?: GpuFirmware[] }>;
  bindStep: (ma: any, reportDataHex: string) => { key?: string; bound: boolean };
}
export type ChutesSteps = Pick<SharedSteps, 'add' | 'done' | 'policySteps'> & {
  intelStep: (quote: Uint8Array) => Promise<{ td: TdReport; intelTcb?: IntelTcb; module: ReturnType<typeof tdxModule> } | undefined>;
  gpuStep: (ma: any, expectedNonce?: string) => Promise<{ gpuCount?: number; gpuFirmware?: GpuFirmware[] }>;
  checks: Check[];
};

const AMD_LABEL = 'Hardware report is signed by AMD (SEV-SNP, chain to AMD root)';
const b64ToText = (b: Uint8Array) => new TextDecoder().decode(b);

/**
 * A NEAR model enclave on AMD SEV-SNP (dstack): AMD's signature over the report (VCEK from AMD's key service, chain
 * to the pinned AMD root, CRL), guest policy (no debug, no migration agent, VMPL 0), key and nonce in REPORT_DATA,
 * the boot software recomputed to MEASUREMENT, the app configuration bound through HOST_DATA, then the same OHTTP
 * key, software policy and GPU steps as on Intel.
 */
async function verifySnpModel(ma: any, o: NearVerifyOptions, s: SharedSteps): Promise<VerificationResult> {
  const { add, done } = s;
  let blob;
  try { blob = parseDstackSnp(ma.dstack_attestation); } catch (e: any) { add('quote', 'Hardware report parses as AMD SEV-SNP', 'fail', e.message); return done(); }
  const rep = blob.report;
  const f = snpFields(rep);
  const platform = parseSnpPlatform(rep);
  if (!platform?.family) { add('amd', AMD_LABEL, 'fail', `CPU r0 has no AMD root for (${platform?.cpu ?? 'unknown'})`); return done(); }

  // 1. AMD signature
  if (!o.fetchAmd) { add('amd', AMD_LABEL, 'fail', "AMD's key service was not reachable from this check"); return done(); }
  try {
    const paths = kdsPaths(rep, platform.family);
    const [vcekDer, chain, crlDer] = await traced('amd kds', Promise.all([o.fetchAmd(paths.vcek), o.fetchAmd(paths.chain), o.fetchAmd(paths.crl)]));
    const { authenticateSev } = await import('@r0computer/verifier/sev');
    await traced('cpu amd sev', throwingWithClockSlack((t) => authenticateSev({ report: rep, vcekDer, certChainPem: b64ToText(chain), crlDer }, new Date(t * 1000)), o.now ?? Date.now() / 1000));
    const v = amdVerdict(platform);
    add('amd', AMD_LABEL, v.status, `${describeSnp(platform)}; ${v.detail}`);
  } catch (e: any) {
    add('amd', AMD_LABEL, 'fail', String(e?.message ?? e).slice(0, 300));
    return done();
  }

  // 2. Guest policy
  const bad: string[] = [];
  if (policyAllowsDebug(f.policy)) bad.push('debugging allowed');
  if (policyAllowsMigration(f.policy)) bad.push('migration agent allowed');
  if (f.vmpl !== 0) bad.push(`VMPL ${f.vmpl}`);
  if (f.signingKey !== 0) bad.push('not signed with the chip key (VCEK)');
  if (f.maskChipKey) bad.push('chip id masked');
  add('debug', 'Enclave is not in debug mode', bad.length ? 'fail' : 'pass', bad.length ? bad.join(', ') : `guest policy 0x${f.policy.toString(16)}, VMPL 0`);

  // 3. Freshness, key binding, OHTTP key
  const rd = bytesToHex(f.reportData);
  if (bytesToHex(blob.reportData) !== rd) add('binding', 'Report data in the blob matches the signed report', 'fail');
  const { key, bound } = s.bindStep(ma, rd);
  if (!key) return done();
  const ohttpKeyConfig = s.ohttpStep(ma, key);

  // 4. Boot software: OS image chain and launch measurement
  let vmConfig: any;
  let osImageHash = '';
  try {
    vmConfig = JSON.parse(blob.vmConfig);
    const x = launchInputs(vmConfig);
    osImageHash = x.osImageHash;
    const ok = bytesToHex(expectedLaunchMeasurement(x)) === bytesToHex(f.measurement);
    add('eventlog', 'Firmware, kernel and boot settings recompute to the measurement AMD signed', ok ? 'pass' : 'fail',
      `OS image ${osImageHash.slice(0, 16)}…, ${x.vcpus} vCPUs, measurement ${bytesToHex(f.measurement).slice(0, 16)}…`);
  } catch (e: any) {
    add('eventlog', 'Firmware, kernel and boot settings recompute to the measurement AMD signed', 'fail', String(e?.message ?? e).slice(0, 200));
  }

  // 5. App identity: mr_config bound by HOST_DATA, compose file hashed into it
  let composeHash = '';
  let appId: string | undefined;
  const engines: Engine[] = [];
  let containers: ReturnType<typeof auditAppConfig>;
  let bootCompose: string | undefined, logActions: unknown[] | undefined; // U-identity-a
  try {
    if (bytesToHex(mrConfigHostData(blob.mrConfig)) !== bytesToHex(f.hostData)) throw new Error('app identity does not hash to the HOST_DATA AMD signed');
    if (vmConfig?.mr_config !== undefined && vmConfig.mr_config !== blob.mrConfig) throw new Error('two different app identities in the report');
    const mc = parseMrConfig(blob.mrConfig);
    composeHash = mc.composeHash; appId = mc.appId;
    const appCompose = typeof ma.info?.tcb_info?.app_compose === 'string' ? ma.info.tcb_info.app_compose : '';
    const ok = !!appCompose && sha256Hex(appCompose) === composeHash;
    add('compose', 'App configuration (docker compose) matches the measured hash', ok ? 'pass' : 'fail', `compose ${composeHash.slice(0, 16)}…`);
    if (ok) {
      try {
        const c = JSON.parse(appCompose);
        if (typeof c.docker_compose_file === 'string') { engines.push(...enginesInCompose(c.docker_compose_file)); containers = auditAppConfig(c); bootCompose = c.docker_compose_file; }
      } catch { /* not JSON: no engines named */ }
    }
  } catch (e: any) {
    add('compose', 'App configuration (docker compose) matches the measured hash', 'fail', String(e?.message ?? e).slice(0, 200));
  }
  add('code', 'Log of deployed model containers is attested (same enclave, our nonce)', 'warn', ma.compose_manager_attestation ? 'not checkable on AMD yet' : 'not provided');

  s.policySteps(engines, containers);
  { const w = await checkWeights(o.model, { boot: bootCompose }); add(w.id, w.label, w.status, w.detail, w.by); } // U-identity-a (the deploy log is not checkable on AMD yet)
  const { gpuCount, gpuFirmware } = await s.gpuStep(ma);

  const measurement = bytesToHex(sha256(enc.encode(['snp', bytesToHex(f.measurement), bytesToHex(f.hostData)].join(':'))));
  return done({
    provider: 'near-ai', model: o.model, teeType: 'AMD SEV-SNP + NVIDIA confidential GPU',
    rtmr: [], composeHash, appId, osImageHash: osImageHash || undefined, measurement, signingKey: key, e2eeKey: bound ? key : undefined,
    signingAddress: ma.signing_address, ohttpKeyConfig, quoteHash: bytesToHex(sha256(rep)), gpuCount, gpuFirmware,
    snpPlatform: { ...platform, amdOpen: amdVerdict(platform).open },
  });
}
