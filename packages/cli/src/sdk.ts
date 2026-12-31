// r0 SDK: the checks the web app runs, for scripts and servers. Same code as the app (packages/attest).
//   verifyEvidenceFile(evidence)        redo an answer's attestation check from its saved evidence (offline, or --fresh)
//   verifyReceiptFile(receipt)           receipt hash, r0 signature, post-quantum signature, enclave signature, content, anchor
//   verifyEnclave({ model | provider })  fresh attestation of a model's enclave (or a provider's router), checked here
//   verifyAppBuild({ origin, root })     every file of the served web app against its build manifest
//   status()                             r0's own 30-minute attestation history
import { checkRelayEnclave, relayFailWords, RELAY_RECHECK_MS, type RelayCheck, type EnclaveRelayInfo } from '../../attest/src/relayEnclave.ts';
import { isPhalaOrigin, relayChangedLine, relayWaitingLines, baseTxLink } from '../../attest/src/relayWords.ts';
import { strictReason } from '../../attest/src/strict.ts';
import { EchoedTagFilter } from '../../attest/src/cacheTag.ts';
import type { PinnedTls } from '../../attest/src/pinnedFetch.node.ts';
import { ToolCallReader, receiptMessages, withCalls, type ToolCall, type ToolCallDelta } from '../../attest/src/toolCalls.ts';
import { ohttpJson, relayedNras, fetchReport, gatewayKeyFor, type OhttpClientOpts, type ChatMessage, type Sampling } from '../../attest/src/client.ts';
import { verifyNearReport, newNonce } from '../../attest/src/near.ts';
import { parseBlocks, mergeBlocks, loggedBlocks, type EngineBlock } from '../../attest/src/enginePolicy.ts';
import { verifyMockReport, verifyMockEhbpReport } from '../../attest/src/mock.ts';
import { pccsFetcher, relayedFetcher, perPlatform } from '../../attest/src/dcap.ts';
import { relayedAmdFetcher, directAmdFetcher } from '../../attest/src/dstackSnp.ts';
import { verifyNrasResponse, nrasAnswer, nrasKeysAnswer, freshNrasKeys, nrasNotChecked, NRAS_REFUSED } from '../../attest/src/nvidia.ts';
import { verifyReceipt, isReceipt } from '../../attest/src/receiptCheck.ts';
import type { Receipt } from '../../attest/src/receipt.ts';
import { decodeShare, parseShare, checkParts, checkReply, shareVerdict, type Opened, type Verdict } from '../../attest/src/share.ts';
import type { Check, VerificationResult } from '../../attest/src/types.ts';
import { checkKeyLog, type KeyLogUse, type SeenHead } from '../../attest/src/keyLogCheck.ts';
import { parseVkey } from '../../attest/src/note.ts';
import { witnessCheck, cosign, stdCosign, TRUSTED_WITNESSES, KEYLOG_ORIGIN, type Witness, type Cosignature, type StdCosignature } from '../../attest/src/witness.ts';
import type { KeyLogEntry, KeyLogHead } from '../../attest/src/tlog.ts';
import { compareHeads, encodeHead } from '../../attest/src/headCompare.ts';
export { encodeHead };
/** r0 mail (MAIL LOCKED): the hardware check of the mail machine, for the mail kit and other readers */
export { verifyMailMachine, MAIL_APP, type TeeCheck as MailMachineCheck, type TeeOpts as MailMachineOpts } from '../../attest/src/mailMachine.ts';
import { serializeKeyConfig, parseKeyConfigList } from '../../attest/src/ohttp.ts';
import { parseExtKeyConfigList, lifetimeProblem, lifetimeTooLong, EXT_KEYS_TYPE, type ExtKey } from '../../attest/src/ohttpExt.ts';
import { tlsCertCheck, judgeIssuances, cannotJudge, type CertInfo, type Issuance } from '../../attest/src/tlsCert.ts';
import { syncKeys } from '../../attest/src/sync.ts';
import { replayEvidence, validEvidence, recorder, type Evidence } from '../../attest/src/evidence.ts';
import { verifyEar, type EarClaims } from '../../attest/src/ear.ts';
import { verifyMachineCheck, type SignedMachineCheck } from '../../attest/src/machineCheck.ts';
import { reportMatchesReceipt, type ChainReport } from '../../attest/src/chainReport.ts';
import { checkRecord, recordLeaf, RECORD_KIND, RECORD_SAYS, RECORD_FAILED, RECORD_LIMITS, type ShieldRecord } from '../../attest/src/shieldRecord.ts';
import { checkLeaf, checkNotary, isNotaryNote, isHash32, notaryNoteValid, type SignedNotaryNote } from '../../attest/src/notary.ts';
import { directRpc, BASE_MAINNET as ANCHOR_MAINNET } from '../../attest/src/anchorCheck.ts';
import { twoSources, callOf, PUBLIC_BASE_RPC } from '../../attest/src/twoSources.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '../../attest/src/bytes.ts';

export const DEFAULT_API = 'https://app.r0.computer/api';
export const NEAR_ATTESTATION = 'https://cloud-api.near.ai/v1/attestation/report';
export const TINFOIL_ROUTER_ATTESTATION = 'https://atc.tinfoil.sh/router-attestation';
const NRAS_URL = 'https://nras.attestation.nvidia.com/v3/attest/gpu';
const NRAS_JWKS = 'https://nras.attestation.nvidia.com/.well-known/jwks.json';
const ME = 'this computer';

/** tlsProbe: reads the certificate of the API's host (item 121). Default: a real TLS connection when the API is
 *  https and no fetchImpl is given (tests and plain-HTTP setups skip the check). */
export interface Options { api?: string; fetchImpl?: typeof fetch; tlsProbe?: (host: string, port: number) => Promise<CertInfo>;
  /** Item 125: send OHTTP to this relay (a third party's) instead of r0's own /relay. */ relayUrl?: string;
  /** Item 125: plain RFC 9458 messages instead of the chunked draft (answers arrive whole, no forward-secrecy extension). */ plainOhttp?: boolean;
  /** Review 127: a configuration saved earlier (`r0 save-config`), so a run through --relay makes no direct request to
   *  r0 at all. Its keys are still checked against the key log, through the relay. */ savedConfig?: any
  /** C-launch: told how many free credits this address has left today, each time free credits are claimed. */ onFreeLeft?: (left: number) => void
  /** PHALA-relay: send through the relay r0 deploys in an enclave at Phala Cloud (checked before the first request and
   *  every 10 minutes: quote, code hash in the key log and allowed by r0's app contract on Base, owner wallet). */ enclaveRelay?: boolean;
  /** Tests and local runs only: accept the local simulator (no hardware). */ allowSimulatedRelay?: boolean;
  /** Tests only: the pinned TLS client for the enclave relay's pass-through port (made here when left out). */ enclaveTls?: PinnedTls; /** no hint to use r0's relay instead */ strict?: boolean }

/** Node, Deno and Bun; false in a web page. */
export const NODE = !!(globalThis as any).process?.versions?.node;

/** PHALA-relay: the enclave relay /config names, or a plain refusal. */
export function enclaveInfo(c: any): EnclaveRelayInfo {
  const e = c?.enclaveRelay;
  if (!e?.origin) throw Object.assign(new Error('r0 does not offer the enclave relay yet, so nothing was sent. Run without --relay enclave to use r0\'s relay.'), { notSent: true });
  // PHALA-relay2: only Phala's addresses (a server of r0's in between could see this computer's address); this
  // computer's own loopback address is allowed for local tests (nothing leaves the machine)
  if (!isPhalaOrigin(e.origin, true) || (e.tlsOrigin !== undefined && !isPhalaOrigin(e.tlsOrigin, true))) throw Object.assign(new Error(`r0 named an enclave relay address that is not Phala's (${String(e.tlsOrigin ?? e.origin).slice(0, 80)}), so nothing was sent. Run without --relay enclave to use r0's relay.`), { notSent: true });
  return e;
}
const relayChecks = new Map<string, RelayCheck>(); // per API and relay (the SDK makes a fresh options object per call)
const relayTls = new Map<string, PinnedTls>();
const relayKey = (o: Options, c: any) => `${o.api ?? DEFAULT_API} ${enclaveInfo(c).origin} ${o.allowSimulatedRelay ? "sim" : ""}`;
/** PHALA-relay2: in Node the SDK talks to the relay's pass-through port, where TLS ends in the enclave, and checks the
 *  key of its own connection. A web page (or a test with its own fetch) uses Phala's gateway and cannot. */
async function enclaveTlsFor(o: Options, c: any): Promise<PinnedTls | undefined> {
  if (o.enclaveTls) return o.enclaveTls;
  if (!NODE || o.fetchImpl) return undefined;
  const k = relayKey(o, c);
  let t = relayTls.get(k);
  if (!t) { t = (await import('../../attest/src/pinnedFetch.node.ts')).pinnedTls(); relayTls.set(k, t); }
  return t;
}
/** Where requests to the enclave relay go: the pass-through port with the pinned client (Node), or Phala's gateway. */
function enclaveRoute(o: Options, c: any): { origin: string; fetchImpl?: typeof fetch } {
  const info = enclaveInfo(c);
  if (!o.enclaveTls && (!NODE || o.fetchImpl)) return { origin: info.origin, fetchImpl: o.fetchImpl };
  // made (and checked) by ensureEnclaveRelay before the first request; until then it refuses everything but the check
  return { origin: info.tlsOrigin ?? info.origin, fetchImpl: (async (u: any, i?: RequestInit) => (await enclaveTlsFor(o, c))!.fetch(u, i)) as typeof fetch };
}
/** Before a request through the enclave relay: a passed check younger than 10 minutes, else a fresh one. The check's
 *  own reads (key log, Base, Intel collateral) go through r0's relay; nothing is sent through the enclave before it passes. */
export async function ensureEnclaveRelay(o: Options, c: any): Promise<RelayCheck> {
  const key = relayKey(o, c);
  const old = relayChecks.get(key);
  const tls = await enclaveTlsFor(o, c);
  if (old?.ok && Date.now() - old.at < RELAY_RECHECK_MS && (!tls || tls.pinned() === old.tlsKey)) return old;
  const plain: Options = { ...o, enclaveRelay: false };
  const ro = relayOpts(plain, c, false);
  let logged: string[] | undefined;
  try { const kl = await verifyKeyLog({ ...plain, config: c, retry: false }); logged = kl.ok ? kl.entries.filter((e: KeyLogEntry) => e.kind === 'relay-compose').map((e: KeyLogEntry) => e.value) : undefined; } catch { logged = undefined; }
  const viaR0Read = async (method: string, params: unknown[]) => {
    const r = await ohttpJson(ro, 'POST', '/chain/read', { chain: 'base', calls: [{ method, params }] });
    const x = r.data?.results?.[0];
    if (r.status !== 200 || !x || x.error !== undefined) throw new Error(x?.error ?? r.data?.error ?? `status ${r.status}`);
    return x.result;
  };
  // REVIEW-D: the reads the verdict rests on are compared with a public Base node (rpcBase), so r0 cannot vouch alone
  const read = twoSources(viaR0Read, directRpc((o as any).rpcBase ?? PUBLIC_BASE_RPC, o.fetchImpl ?? fetch));
  const call = callOf(read);
  const info = enclaveInfo(c);
  if (tls && !info.tlsOrigin) throw Object.assign(new Error(`r0 names no pass-through address for the enclave relay, so this computer cannot check the relay's TLS key. Nothing was sent.${o.strict ? '' : " Run without --relay enclave to use r0's relay."}`), { notSent: true });
  tls?.pin(undefined);
  const check = await checkRelayEnclave({ info: tls ? { ...info, origin: info.tlsOrigin! } : info, logged, call, read, fetchImpl: tls ? tls.fetch : o.fetchImpl, allowSimulated: o.allowSimulatedRelay,
    ...(tls ? { connKey: () => tls.seen() } : {}),
    fetchCollateral: relayedFetcher((quote) => ohttpJson(ro, 'POST', '/attest/collateral', { quote })) });
  if (check.ok && tls) tls.pin(check.tlsKey);
  relayChecks.set(key, check);
  if (!check.ok) throw Object.assign(new Error(`The enclave relay is not answering (${relayFailWords(check)}). Nothing was sent.${o.strict ? '' : " Run without --relay enclave to use r0's relay."}`), { notSent: true, check });
  return check;
}

/** PHALA-relay2: check the enclave relay now (sends no message) and say what r0's delay contract shows: "Relay code
 *  last changed …" and any "New relay code is waiting. It can start on …" with the transaction and the compose diff. */
export const RELAY_NOT_OFFERED_CHECK = 'r0 does not offer the enclave relay yet, so there is nothing to check. Requests use r0\'s own relay until it starts.';
export async function relayCheckNow(o: Options): Promise<{ ok: boolean; check?: RelayCheck; lines: string[]; error?: string }> {
  const c = await config(o);
  let check: RelayCheck | undefined, error: string | undefined;
  // NIGHT-42d: nothing to check yet; the chat refusal ('Run without --relay enclave ...') named an option not given here
  if (!c?.enclaveRelay?.origin) return { ok: false, lines: [], error: RELAY_NOT_OFFERED_CHECK };
  try { check = await ensureEnclaveRelay({ ...o, enclaveRelay: true }, c); } catch (e: any) { check = e?.check; error = e?.message ?? String(e); }
  return { ok: !!check?.ok, check, lines: relayCodeLines(check), ...(error ? { error } : {}) };
}
/** The same lines as the app shows, as plain text. */
export function relayCodeLines(check: RelayCheck | undefined): string[] {
  const out: string[] = [];
  const changed = relayChangedLine(check?.delay);
  if (changed) out.push(changed + '.');
  for (const w of relayWaitingLines(check?.delay)) out.push(`${w.text}.${w.tx ? ` Transaction: ${baseTxLink(w.tx)}` : ''}${w.source ? ` Compose diff: ${w.source}` : ''}`);
  return out;
}

async function readCert(o: Options): Promise<{ cert?: CertInfo; why?: string; failed?: boolean }> {
  let u: URL;
  try { u = new URL(o.api ?? DEFAULT_API); } catch { return { why: 'the API address is not a URL' }; }
  if (u.protocol !== 'https:') return { why: 'the API address is plain HTTP (a local setup), so there is no certificate' };
  // Review 127: through a third-party relay, no direct connection to r0 is made, this check included.
  if (o.relayUrl) return { why: 'not checked: with --relay this computer makes no direct connection to r0' };
  if (!o.tlsProbe && !NODE) return { why: 'a web page cannot read the certificate; the browser checks it against its own list of authorities' };
  const probe = o.tlsProbe ?? (o.fetchImpl ? undefined : async (h: string, p: number) => (await import('../../attest/src/tlsProbe.node.ts')).probeCert(h, p));
  if (!probe) return { why: 'no TLS connection to check (test setup)' };
  try { return { cert: await probe(u.hostname, Number(u.port || 443)) }; } catch (e: any) { return { failed: true, why: `the certificate could not be read (${String(e?.message ?? e).slice(0, 80)}), so it was not checked` }; }
}

export async function config(o: Options) {
  if (o.savedConfig) return o.savedConfig;
  const f = o.fetchImpl ?? fetch;
  const api = o.api ?? DEFAULT_API;
  const r = await f(api + '/config');
  // NIGHT-4t: api set to the site (https://app.r0.computer) instead of its API gave "Unexpected token '<'" or "gateway
  // unreachable (status 404)"; now the address tried is named, with the right one for r0 itself
  const hint = `Is api the address of r0's API? For r0 itself it is ${DEFAULT_API}`;
  if (!r.ok) throw new Error(r.status === 404 ? `${api}/config was not found (404). ${hint}` : `r0 gateway unreachable (status ${r.status} from ${api}/config)`);
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error(`${api}/config answered with ${/^\s*</.test(text) ? 'a web page' : 'something that is not JSON'}, not r0's configuration. ${hint}`); }
}
/** OHTTP options. When the gateway rejects the key (daily rotation), the new configuration is used only after its
 *  keys are found in r0's public key log (item 75); the check itself never retries, so it cannot loop. */
export const relayOpts = (o: Options, c: any, retry = true): OhttpClientOpts => ({
  ...(o.enclaveRelay ? { beforeSend: async () => { await ensureEnclaveRelay(o, c); } } : {}),
  relayUrl: o.enclaveRelay ? enclaveRoute(o, c).origin + '/api/relay' : o.relayUrl ?? (o.api ?? DEFAULT_API) + '/relay', plain: o.plainOhttp, gatewayKeyConfig: c.gatewayKeyConfig, gatewayKeyConfigs: c.gatewayKeyConfigs, gatewayKeysExt: c.gatewayKeysExt, requireLifetimes: c.mode === 'live', requirePq: c.mode === 'live', fetchImpl: o.enclaveRelay ? enclaveRoute(o, c).fetchImpl : o.fetchImpl,
  onKeyRejected: retry ? async () => {
    if (o.savedConfig) throw new Error('the saved configuration\'s relay key is no longer accepted (r0 replaces it every day), so nothing was sent. Save a fresh one with "r0 save-config FILE", ideally at another time or from another network.');
    const n = await config(o);
    // Review 80a: only the relay keys may change on rotation (a new signer would vouch for its own new log), and the
    // new log must extend the head this computer saved (--state), like the first check.
    const changed = (['receiptSigner', 'issuerKey', 'checkpointKey'] as const).filter((k) => (c[k] ?? '') !== (n[k] ?? ''));
    if (changed.length) throw new Error(`r0 sent a new relay key together with other new keys (${changed.join(', ')}), so nothing was sent. Run the command again to check the new keys first.`);
    const seen = (o as { keyLogSeen?: SeenHead; seen?: SeenHead }).keyLogSeen ?? (o as { seen?: SeenHead }).seen;
    let kl;
    try { kl = await verifyKeyLog({ ...o, config: n, retry: false, seen }); } catch (e: any) {
      throw new Error(`r0 sent a new relay key that could not be checked against its public key log (${e?.message ?? e}), so nothing was sent. Try again.`);
    }
    if (!kl.ok) throw new Error(`r0 sent a new relay key that failed the public key log check (${kl.check?.detail ?? kl.witness?.detail ?? kl.checkpoint?.detail ?? 'no detail'}), so nothing was sent`);
    return n;
  } : undefined,
});
const relabel = (v: VerificationResult): VerificationResult => ({ ...v, checks: v.checks.map((c) => ({ ...c, by: c.by.replace(/your browser/g, ME) })) });

export async function verifyReceiptFile(r: Receipt, o: Options & { rpc?: string; rpcBase?: string } = {}) {
  if (!isReceipt(r)) throw new Error('this is not an r0 receipt');
  return verifyReceipt(r, { api: o.api ?? DEFAULT_API, me: ME, fetchImpl: o.fetchImpl, rpc: o.rpc, rpcBase: o.rpcBase });
}

/** U-verifyshare: checks a shared answer, a link (".../#/s/...") or a shared file's text, the way the app's share page
 *  does: the text against the receipt, r0's and the enclave's signatures, the recorded hardware check, and the enclave's
 *  reply when the share carries it. Only r0's public config (its current receipt keys) and the chain are read. The
 *  text (`opened`) is returned only when the verdict allows it to be shown. */
export async function verifyShare(input: string, o: Options & { rpc?: string; rpcBase?: string } = {}): Promise<{ verdict: Verdict; why: string; ok: boolean; checks: Check[]; fromEnclave: boolean; mode: 'answer' | 'qa'; model: string; provider: string; answeredAt: string; opened?: Opened }> {
  const t = input.trim();
  const p = /^https?:\/\/[^\s]*#\/s\//.test(t) || t.startsWith('#/s/') ? await decodeShare(t) : parseShare(t);
  const cfg: any = await fetchConfig(o).catch(() => undefined);
  const bind = checkParts(p, ME);
  const reply = await checkReply(p, ME);
  const res = await verifyReceiptFile(p.receipt as Receipt, o);
  const checks = [bind.check, ...(reply ? [reply] : []), ...res.checks.filter((c) => c.id !== 'content' && c.id !== 'reasoning')];
  const v = shareVerdict(p, reply ? [...res.checks, reply] : res.checks, bind.check, cfg);
  const c = p.receipt.core;
  return { ...v, ok: v.verdict === 'verified', checks, fromEnclave: reply?.status === 'pass', mode: p.mode, model: c.model, provider: c.provider, answeredAt: c.answeredAt,
    ...(v.verdict === 'verified' || v.verdict === 'partly' || v.verdict === 'demo' ? { opened: bind.opened } : {}) };
}

/**
 * Asks an enclave for a fresh attestation (random nonce from this computer) and checks it here.
 * Through r0 (default): the report travels through r0's relay, like in the app. direct: from the provider itself,
 * with no r0 server involved (NVIDIA's GPU attestation service is then called directly too).
 */
export async function verifyEnclave(p: Options & { model?: string; provider?: string; direct?: boolean }): Promise<VerificationResult & { evidence?: Evidence }> {
  const f = p.fetchImpl ?? fetch;
  const nonce = newNonce();
  const c = p.direct && p.model ? undefined : await config(p);
  const o = c ? relayOpts(p, c) : undefined;
  const provider = p.provider ?? (p.model ? c?.models.find((m: any) => m.id === p.model)?.provider ?? /^(tinfoil|chutes)\//.exec(p.model)?.[1] : undefined);
  const model = p.model ?? (p.provider ? 'router' : c?.models[0]?.id);
  if (!model) throw new Error('no model offered');
  let data: any;
  if (p.direct) {
    // The instance key and image list a device needs come from routes that ask for a provider key, which r0's gateway has.
    if (provider === 'chutes') throw new Error('--direct is not possible for Chutes models: their key list needs a provider account. Run it without --direct (the report still goes through the relay and is checked here).');
    if (provider === 'tinfoil' || p.provider === 'tinfoil') {
      const r = await f(`${TINFOIL_ROUTER_ATTESTATION}?nonce=${nonce}`);
      data = { provider: 'tinfoil', host: r.headers.get('tinfoil-router-host') ?? '', document: await r.text() };
    } else {
      const r = await f(`${NEAR_ATTESTATION}?model=${encodeURIComponent(model.replace(/^tinfoil\//, ''))}&signing_algo=ed25519&nonce=${nonce}`);
      if (!r.ok) throw new Error(`provider returned ${r.status}`);
      data = await r.json();
    }
  } else {
    // NIGHT-4ah: a model id r0 does not list got the gateway's bare 'unknown model'; now the closest listed ids, as in chat
    if (!p.provider) data = await fetchReport(o!, model, nonce).catch((e) => {
      if (String(e?.message) !== 'unknown model') throw e;
      const near = nearModels(model, (c?.models ?? []).map((m: any) => m.id));
      throw new Error(`model not offered: ${model}${near.length ? `; closest: ${near.join(', ')}` : ''}`);
    });
    else {
      const rep = await ohttpJson(o!, 'GET', `/attest/provider?provider=${encodeURIComponent(p.provider)}&nonce=${nonce}`);
      if (rep.status !== 200) throw new Error(rep.data?.error ?? `attestation unavailable (status ${rep.status})`);
      data = rep.data;
    }
  }
  // Everything checked is kept as evidence (the same format the app keeps), so the check can be redone later offline.
  const withEvidence = (v: VerificationResult, format: Evidence['format'], extra: Partial<Evidence> = {}) =>
    ({ ...v, evidence: { v: 1, kind: 'r0-attestation-evidence', format, provider: v.provider, model, nonce, capturedAt: v.verifiedAt, report: data, ...extra } as Evidence });
  if (data?.mock) return withEvidence(relabel(data.kind === 'ehbp' ? verifyMockEhbpReport(data, nonce, data.model ?? model) : verifyMockReport(data, nonce, model)), data.kind === 'ehbp' ? 'mock-ehbp' : 'mock');
  if (typeof data?.document === 'string') {
    const { verifyTinfoilDocument } = await import('../../attest/src/tinfoil.ts');
    return withEvidence(relabel(await verifyTinfoilDocument(data, nonce, model)), 'tinfoil');
  }
  // r0's emergency block list comes from the gateway, through the relay. With --direct no r0 server is contacted, so
  // only the built-in list applies; the check then says the emergency list was not loaded.
  let engineBlocks: EngineBlock[] | undefined;
  if (o) engineBlocks = await policyBlocks(p, o);
  const rec = recorder(perPlatform(p.direct || !o ? pccsFetcher() : relayedFetcher((quote) => ohttpJson(o, 'POST', '/attest/collateral', { quote }))), {
    fetch: async (payload) => {
      if (p.direct || !o) {
        const [r, k] = await Promise.all([f(NRAS_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload }), f(NRAS_JWKS)]);
        const response = await r.json().catch(() => undefined);
        const direct = () => new Error(`${NRAS_REFUSED}: it now asks for an API key, which --direct does not send, so the GPUs are not checked yet`);
        const answer = nrasAnswer(r.status, response, direct);
        const keys = (x: Response) => x.json().catch(() => undefined).then((b) => nrasKeysAnswer(x.status, b, direct));
        return { response: answer, jwks: await freshNrasKeys(answer, await keys(k), () => f(NRAS_JWKS).then(keys)) };
      }
      const r = await relayedNras(o, payload);
      return { response: nrasAnswer(r.status, r.body), jwks: r.jwks };
    },
    verify: (response, jwks, n) => verifyNrasResponse(response, jwks, n),
  }, p.direct || !o ? directAmdFetcher(f) : relayedAmdFetcher((path) => ohttpJson(o, 'GET', path)));
  const v = relabel(await verifyNearReport(data, { nonce, model, engineBlocks, fetchCollateral: rec.fetchCollateral, verifyGpu: rec.verifyGpu, fetchAmd: rec.fetchAmd }));
  nrasNotChecked(v); // U-nraskey: NVIDIA refused r0, so the GPUs are not checked: nothing is sent
  return withEvidence(v, 'near', rec.captured());
}

/** Downloads the web app's build manifest and every file, and checks them (nothing is written). */
export async function verifyAppBuild(p: { origin?: string; root?: string; fetchImpl?: typeof fetch } = {}): Promise<{ root: string; commit: string; files: number; checks: Check[] }> {
  const f = p.fetchImpl ?? fetch;
  const base = (p.origin ?? 'https://app.r0.computer').replace(/\/+$/, '');
  const m = await (await f(base + '/build-manifest.json')).json() as { root: string; commit: string; dirty?: boolean; files: Record<string, string> };
  const paths = Object.keys(m.files).sort();
  const root = bytesToHex(sha256(new TextEncoder().encode(paths.map((x) => `${m.files[x]}  ${x}\n`).join(''))));
  const checks: Check[] = [];
  checks.push({ id: 'root', label: 'The file list adds up to the manifest root hash', status: root === m.root ? 'pass' : 'fail', detail: root, by: ME });
  if (p.root) checks.push({ id: 'pinned', label: 'The root hash is the one you expected', status: root === p.root ? 'pass' : 'fail', detail: p.root, by: ME });
  const bad: string[] = [];
  for (const x of paths) {
    const r = await f(base + (x === '/index.html' ? '/' : x));
    if (!r.ok || bytesToHex(sha256(new Uint8Array(await r.arrayBuffer()))) !== m.files[x]) bad.push(x);
  }
  checks.push({ id: 'files', label: `Every served file matches the manifest (${paths.length - bad.length} of ${paths.length})`, status: bad.length ? 'fail' : 'pass', detail: bad.join(', ') || undefined, by: ME });
  checks.push({ id: 'commit', label: 'The build names its source commit', status: m.commit && !m.dirty ? 'pass' : 'warn', detail: m.commit, by: ME });
  return { root, commit: m.commit, files: paths.length, checks };
}

export async function status(o: Options = {}) {
  const r = await (o.fetchImpl ?? fetch)((o.api ?? DEFAULT_API) + '/status');
  if (!r.ok) throw new Error(`status unavailable (${r.status})`);
  return r.json() as Promise<{ mode: string; lastRun?: string; targets: { id: string; name: string; provider: string; kind: string; points: { t: string; state: string; m?: string; why?: string }[]; changes?: { t: string; what: string; from: string; to: string }[] }[] }>;
}

/**
 * Checks r0's public key log through the relay: signed head, entries hash to it, the keys r0's config gives out are
 * all logged, and (with `seen`, the head you accepted last time) that the log only grew. `root`: also require this
 * web-app build root to be logged. Returns the head to keep for next time.
 */
/** Compares another person's (or device's) key log head code with the log as this client sees it. */
export async function compareKeyLogHead(o: Options & { code: string }) {
  const res = await verifyKeyLog(o);
  if (!res.ok) return { log: res, compare: undefined };
  const c = await config(o);
  const ro = relayOpts(o, c);
  const { verifyMessage } = await import('./sigDeps.ts');
  const compare = await compareHeads({
    mine: { head: res.head, entries: res.entries }, code: o.code, signer: c.receiptSigner,
    verifySig: (message, signature, address) => verifyMessage({ address: address as `0x${string}`, message, signature: signature as `0x${string}` }),
    proof: async (first, second) => { const r = await ohttpJson(ro, 'GET', `/keylog/consistency?first=${first}&second=${second}`); if (r.status !== 200) throw new Error(`status ${r.status}`); return r.data?.proof; },
  });
  return { log: res, compare };
}

/** r0's pinned origin for r0's own API; for another deployment (--api), the name of its logged checkpoint key. */
function keylogOrigin(o: Options, c: { checkpointKey?: string }): string | undefined {
  if ((o.api ?? DEFAULT_API) === DEFAULT_API) return KEYLOG_ORIGIN;
  return c.checkpointKey ? parseVkey(c.checkpointKey)?.name : undefined;
}

export async function verifyKeyLog(o: Options & { seen?: SeenHead; root?: string; witnesses?: Witness[]; config?: any; retry?: boolean; /** S1-dev: more keys this caller is about to use */ extraUses?: KeyLogUse[] } = {}) {
  // Check the very configuration the caller will use (item 75): a second /config fetch could get different keys.
  const c = o.config ?? await config(o);
  const ro = relayOpts(o, c, o.retry ?? true);
  const h = await ohttpJson(ro, 'GET', '/keylog/head');
  if (h.status !== 200) throw new Error(`key log unavailable (status ${h.status})`);
  const head = h.data as KeyLogHead;
  let entries: KeyLogEntry[] = [];
  while (entries.length < head.size) {
    const r = await ohttpJson(ro, 'GET', `/keylog/entries?start=${entries.length}&end=${head.size}`);
    if (r.status !== 200 || !r.data?.entries?.length) throw new Error('key log entries unavailable');
    entries = entries.concat(r.data.entries);
  }
  const uses: KeyLogUse[] = [
    { kind: 'ohttp-key', value: bytesToHex(serializeKeyConfig(gatewayKeyFor(ro))), label: 'relay encryption key', required: true, newest: { level: 'warn', graceMs: 3600_000 } },
    { kind: 'ohttp-key', value: c.gatewayKeyConfig, label: 'classic relay key', required: true, newest: { level: 'warn', graceMs: 3600_000 } },
    // U-keytag: a credit key that is not the newest logged one could single this program out (fail a day after a newer one).
    { kind: 'credit-issuer-key', value: c.issuerKey, label: 'credit signing key', required: true, newest: { level: 'fail', graceMs: 24 * 3600_000 } },
    { kind: 'receipt-signer', value: c.receiptSigner, label: 'receipt key', required: true },
    ...(c.receiptPqKeyId ? [{ kind: 'receipt-pq-key' as const, value: c.receiptPqKeyId, label: 'post-quantum receipt key', required: true }] : []),
    ...(c.earKey ? [{ kind: 'ear-key' as const, value: c.earKey, label: 'attestation result key', required: true }] : []),
    ...(c.checkpointKey ? [{ kind: 'checkpoint-key' as const, value: c.checkpointKey, label: 'checkpoint key', required: true }] : []),
    ...(o.root ? [{ kind: 'app-build' as const, value: o.root, label: 'web app build ' + o.root.slice(0, 12), required: true }] : []),
    ...(o.extraUses ?? []),
  ];
  const { verifyMessage } = await import('./sigDeps.ts');
  const result = await checkKeyLog({
    head, entries, expectSigner: c.receiptSigner, uses, previous: o.seen, by: ME,
    verifySig: (message, signature, address) => verifyMessage({ address: address as `0x${string}`, message, signature: signature as `0x${string}` }),
  });
  // Standard checkpoint (item 67): read after the entries, so it can only be the same tree or a newer one.
  let checkpoint;
  if (result.ok && c.checkpointKey) {
    const cp = await ohttpJson(ro, 'GET', '/keylog/checkpoint');
    const { checkpointCheck } = await import('../../attest/src/checkpointCheck.ts');
    let proof: Uint8Array[] | undefined;
    const size = typeof cp.data === 'string' ? Number(cp.data.split('\n')[1]) : NaN;
    if (Number.isSafeInteger(size) && size > entries.length && entries.length > 0) {
      const pr = await ohttpJson(ro, 'GET', `/keylog/consistency?first=${entries.length}&second=${size}`);
      if (pr.status === 200 && Array.isArray(pr.data?.proof) && pr.data.proof.every((h: unknown) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))) proof = pr.data.proof.map(hexToBytes);
    }
    checkpoint = cp.status === 200 && typeof cp.data === 'string'
      ? checkpointCheck({ note: cp.data, vkey: c.checkpointKey, entries, by: ME, proof })
      : { id: 'checkpoint', label: "r0's standard checkpoint matches its key log", status: 'fail' as const, detail: `checkpoint unavailable (status ${cp.status})`, by: ME };
  }
  const trusted = o.witnesses ?? TRUSTED_WITNESSES;
  let witness;
  if (result.ok) {
    let cosigs: unknown[] = [];
    if (trusted.length) { const w = await ohttpJson(ro, 'GET', '/keylog/cosignatures'); if (w.status === 200 && Array.isArray(w.data?.cosignatures)) cosigs = w.data.cosignatures; }
    witness = witnessCheck({ head, entries, cosigs, trusted, by: ME, origin: keylogOrigin(o, c) });
  }
  // Item 121: the certificate of the API's host against the tls-cert entries, only from a log that passed.
  let tls: Check | undefined;
  if (result.ok) { const r = await readCert(o); tls = tlsCertCheck(r.cert, entries, ME, r.why, r.failed); }
  return { ...result, ok: result.ok && witness?.status !== 'fail' && checkpoint?.status !== 'fail', witness, checkpoint, tls, head, entries };
}

/** Runs one witness round: checks r0's key log (signed, complete, only grew since `seen`), then cosigns the head with
 *  the witness key and hands the cosignature to r0. Refuses to sign a log that failed any check. */
export async function witnessRound(o: Options & { secretKey: string; name: string; seen?: SeenHead; now?: number; standard?: boolean; persist?: (accept: SeenHead) => void }) {
  // Review 96c: one configuration, the one the log check used, also names the checkpoint origin.
  const c = await config(o);
  const res = await verifyKeyLog({ ...o, witnesses: [], config: c });
  if (!res.ok || !res.accept) return { ok: false as const, check: res.check, head: res.head };
  const time = Math.floor((o.now ?? Date.now()) / 1000);
  // Standard format (item 68) when r0 publishes checkpoints; r0's own format otherwise.
  const origin = c.checkpointKey ? keylogOrigin(o, c) : undefined;
  const cs: Cosignature | StdCosignature = origin && o.standard !== false
    ? stdCosign(o.secretKey, o.name, origin, res.head.size, res.head.root, time)
    : cosign(o.secretKey, o.name, res.head.size, res.head.root, time);
  // Review 96a: remember the head before the cosignature leaves this computer. If r0 kept it and answered an error,
  // the next run still starts from this head, so it can never get a second cosignature for a different log of the
  // same (or a smaller) size: the log check refuses anything that does not extend the saved head.
  o.persist?.(res.accept);
  const r = await ohttpJson(relayOpts(o, c), 'POST', '/keylog/cosign', cs);
  if (r.status !== 200) throw new Error(`r0 did not accept the cosignature: ${r.data?.error ?? r.status}`);
  return { ok: true as const, check: res.check, head: res.head, accept: res.accept, cosignature: cs };
}

/** Redoes an attestation check from a saved evidence file. Offline by default (judged as at the time of the answer).
 *  fresh: today's date with new collateral straight from Intel's PCS, plus r0's current list of blocked inference
 *  builds (r0 can only add blocks), so revocations published after the answer apply. */
/** r0's served block list merged with the blocks in its public key log (checked here). A block r0 drops from its
 *  list without a logged unblock still applies. */
async function policyBlocks(o: Options, ro: Parameters<typeof ohttpJson>[0]): Promise<EngineBlock[] | undefined> {
  let served: EngineBlock[] | undefined;
  try { const b = await ohttpJson(ro, 'GET', '/policy/blocks'); if (b.status === 200) served = parseBlocks(b.data); } catch { /* built-in only */ }
  let logged: EngineBlock[] | undefined;
  try { const k = await verifyKeyLog(o); if (k.ok) logged = loggedBlocks(k.entries); } catch { /* log unavailable */ }
  return mergeBlocks(served, logged);
}

export async function verifyEvidenceFile(e: Evidence, o: Options & { fresh?: boolean; pccsUrl?: string } = {}) {
  if (!validEvidence(e)) throw new Error('not an r0 attestation evidence file');
  let engineBlocks: EngineBlock[] | undefined;
  if (o.fresh) {
    try { const c = await config(o); engineBlocks = await policyBlocks(o, relayOpts(o, c)); } catch { /* built-in list only */ }
  }
  const v = await replayEvidence(e, o.fresh ? { at: 'now', fetchCollateral: pccsFetcher(o.pccsUrl), fetchAmd: directAmdFetcher(o.fetchImpl ?? fetch), engineBlocks } : {});
  return relabel(v);
}

/** X402-check: a paid machine check from r0's server, verified here without asking r0: its signature (pin r0's
 *  check-key from the key log with `key`), that its parts agree, and every check repeated offline on its evidence. */
export async function verifyCheckFile(s: SignedMachineCheck, o: { key?: string } = {}) {
  return verifyMachineCheck(s, { key: o.key });
}

/** X402-report: a paid report file ({report, receipt}): the receipt's own checks (signatures, hardware record,
 *  anchoring) and that the facts, the rules and the text are exactly what the receipt covers. It cannot show that the
 *  facts are right: read them again at report.facts.block to check that. */
export async function verifyReportFile(x: { report: ChainReport; receipt: Receipt }, o: Options & { rpc?: string; rpcBase?: string } = {}) {
  if (!x || typeof x !== 'object' || !x.report || !x.receipt) throw new Error('not an r0 report file (it needs report and receipt)');
  const match = reportMatchesReceipt(x.report, x.receipt);
  const receipt = await verifyReceiptFile(x.receipt, o);
  return { ok: match.ok && receipt.ok, match, receipt };
}

/** X402-notary: is this hash (or the hash in a notary note) in a batch on Base? Read from r0's public batch list and
 *  r0's contract on the chain (the chain's time is the proof). A note's signature is checked too (pin `key`). */
export async function verifyNotary(x: string | SignedNotaryNote, o: Options & { key?: string; rpc?: string; rpcBase?: string } = {}) {
  const f = o.fetchImpl ?? fetch, API = (o.api ?? DEFAULT_API).replace(/\/+$/, '');
  const note = typeof x === 'string' ? undefined : x;
  if (note && !isNotaryNote(note)) throw new Error('not an r0 notary note');
  const hash = note ? note.note.hash : String(x).toLowerCase();
  if (!isHash32(hash)) throw new Error('give a 32-byte hash (0x and 64 hex characters) or a notary note file');
  const sepolia = directRpc(o.rpc ?? 'https://sepolia.base.org', f), mainnet = directRpc(o.rpcBase ?? 'https://mainnet.base.org', f);
  const outcome = await checkNotary(hash, {
    rpc: (m, p, id) => (id === ANCHOR_MAINNET ? mainnet : sepolia)(m, p),
    list: async (id) => { const res = await f(`${API}/receipts/batches?chain=${id}`, { credentials: 'omit' }); if (res.ok === false) throw new Error(`HTTP ${res.status}`); return res.json(); },
  });
  return { hash, outcome, ...(note ? { noteValid: notaryNoteValid(note, o.key), note: note.note, key: note.signature.key } : {}) };
}

/** PHALA-shield: a Shielded record file ({record, salt}, as the app downloads it). Checks the forwarder's signature,
 *  that its build is in r0's public key log, and that its hash is in r0's batch on Base. With the exact text sent
 *  (placeholders, not the real values) and the answer, its hashes are checked too. */
export async function verifyShieldRecord(file: { record: ShieldRecord; salt?: string }, o: Options & { rpc?: string; rpcBase?: string; messages?: { role: string; content: string }[]; answer?: string } = {}) {
  const r = file?.record;
  if (r?.kind !== RECORD_KIND) throw new Error('not an r0 Shielded record file');
  const f = o.fetchImpl ?? fetch, API = (o.api ?? DEFAULT_API).replace(/\/+$/, '');
  let logged: string[] | undefined;
  try { const kl = await verifyKeyLog({ ...o, retry: false }); logged = kl.ok ? kl.entries.filter((e: KeyLogEntry) => e.kind === 'forwarder-compose').map((e: KeyLogEntry) => e.value) : undefined; } catch { logged = undefined; }
  const salt = typeof file.salt === 'string' && /^[0-9a-f]{64}$/.test(file.salt) ? file.salt : undefined;
  const c = checkRecord(r, { ...(logged ? { composes: logged } : {}), ...(salt && o.messages ? { salt, messages: o.messages } : {}), ...(salt && o.answer !== undefined ? { salt, answer: o.answer } : {}) });
  const sepolia = directRpc(o.rpc ?? 'https://sepolia.base.org', f), mainnet = directRpc(o.rpcBase ?? 'https://mainnet.base.org', f);
  const anchor = await checkLeaf(recordLeaf(r), {
    rpc: (m, p, id) => (id === ANCHOR_MAINNET ? mainnet : sepolia)(m, p),
    list: async (id) => { const res = await f(`${API}/receipts/batches?chain=${id}`, { credentials: 'omit' }); if (res.ok === false) throw new Error(`HTTP ${res.status}`); return res.json(); },
  });
  const ok = c.ok && anchor.state !== 'mismatch';
  return { record: r, ok, checks: c.checks, keyLogRead: !!logged, anchor, says: ok ? RECORD_SAYS : RECORD_FAILED, limits: RECORD_LIMITS }; // NIGHT-45d: a failed record makes no claim
}

/** r0's signed attestation results (EAR JWTs) from its status watcher, each checked against the EAR key in /config.
 *  Run `keylog` too: it checks that this key is in r0's public key log. */
export async function statusEar(o: Options & { nowS?: number } = {}) {
  const c = await config(o);
  const f = o.fetchImpl ?? fetch;
  const r = await f((o.api ?? DEFAULT_API) + '/status/ear');
  if (!r.ok) throw new Error(`signed results unavailable (status ${r.status})`);
  const j = await r.json() as { publicKey: string; results: Record<string, string> };
  if (!c.earKey || j.publicKey !== c.earKey) throw new Error('the results key differs from the key in /config');
  const out: { target: string; ok: boolean; claims?: EarClaims; error?: string; jwt: string }[] = [];
  for (const [target, jwt] of Object.entries(j.results ?? {})) {
    try { out.push({ target, ok: true, claims: verifyEar(jwt, c.earKey, o.nowS), jwt }); } catch (e: any) { out.push({ target, ok: false, error: e.message, jwt }); }
  }
  return { publicKey: c.earKey as string, results: out };
}

/** The encryptions this version can send with: NEAR E2EE v4 (the default), EHBP and Chutes e2e v1. */
export const sendable = (m: { e2ee?: string }) => m.e2ee === undefined || ['near-v4', 'ehbp', 'chutes-v1'].includes(m.e2ee);

/** One question to a model, the way the app sends it: the enclave and r0's key log are checked first (nothing is sent
 *  if either fails), free credits are claimed as blind tokens, the question is encrypted end to end to the enclave key
 *  and sent through the relay. Returns the answer, the checks and (unless `receipt: false`) a signed receipt. */
export async function chat(p: Options & { question?: string; model?: string; receipt?: boolean; onDelta?: (text: string) => void; keyLogSeen?: SeenHead; /** true or "strict": Strict pace (default when set); "standard": the faster pace the app uses; false: none */ pace?: boolean | "standard" | "strict"; strict?: boolean; cacheSalt?: boolean;
  /** Where the blind tokens come from (default: the public free tier). The operator's smoke tool mints its own (P1e). */
  tokens?: (n: number) => Promise<string[]>;
  /** Told about the tokens of a request that failed, with its error (creditSettle.ts), so unspent ones are kept. */
  onUnanswered?: (tokens: string[], e: unknown) => void;
  /** One image as a data URL (JPEG or PNG), sent only inside the encrypted body; only to models that read images. */
  image?: string;
  /** W6: a whole conversation (OpenAI-style messages) instead of one question; system messages are kept and covered
   *  by the receipt. Image parts only for models that read images. */
  messages?: ChatMessage[]; maxTokens?: number; signal?: AbortSignal; sampling?: Sampling;
  /** U-r0guide-2: the model's least thinking ('none' or 'low', as the app's Short thinking), only inside the encrypted
   *  body; sent only to models that list a level (not Chutes, slower there), else ignored. */
  effort?: 'none' | 'low'; onReasoning?: (text: string) => void; onToolCalls?: (d: ToolCallDelta[]) => void; /** internal (research tools), NEAR only */ tap?: { wire?(c: Uint8Array): void; key?(k: any): void } }) {
  if (!p.messages?.length && !p.question) throw new Error('nothing to send');
  const c = await config(p);
  const models: any[] = c.models ?? [];
  const m = p.model ? models.find((x) => x.id === p.model) : [...models].sort((a, b) => (a.credits ?? 1) - (b.credits ?? 1))[0];
  if (!m) { const near = p.model ? nearModels(p.model, models.filter(sendable).map((x) => x.id)) : []; throw new Error(p.model ? `model not offered: ${p.model}${near.length ? `; closest: ${near.join(', ')}` : ''}` : 'no model offered'); }
  if (!sendable(m)) throw new Error(`${m.id}: this version of the command line does not know this provider's encryption (${m.e2ee}); get a newer one`);
  const kl = await verifyKeyLog({ ...p, seen: p.keyLogSeen, config: c });
  let v = await verifyEnclave({ ...p, model: m.id });
  const checksOf = (v: VerificationResult) => [...v.checks, kl.check, ...(kl.witness ? [kl.witness] : []), ...(kl.tls && kl.tls.status !== 'skip' ? [kl.tls] : [])].filter(Boolean) as Check[];
  let checks = checksOf(v);
  if (v.state === 'failed' || !kl.ok || !v.identity?.e2eeKey) return { sent: false as const, model: m.id, verification: v, checks, keyLog: kl };
  // Item 93: with --strict, any warning (the enclave's or the key log's) refuses too, as strict mode does in the app.
  let strictWhy = p.strict ? strictReason({ state: v.state, checks }) : undefined;
  if (strictWhy) return { sent: false as const, model: m.id, verification: v, checks, keyLog: kl, strict: strictWhy };
  const o = relayOpts(p, c);
  const { prepareToken } = await import('../../attest/src/credits.ts');
  const { b64url, b64urlDecode } = await import('../../attest/src/bytes.ts');
  const { privateChat, creditsFor } = await import('../../attest/src/client.ts');
  const { makeReceipt } = await import('../../attest/src/makeReceipt.ts');
  const f = p.fetchImpl ?? fetch;
  // Item 147: a fresh random tag first, so the provider's shared prompt cache cannot match another user's request.
  // The receipt records the question without it (review 149: a shared receipt must not give the tag away).
  const { saltLine } = await import('../../attest/src/cacheTag.ts');
  const { bytesToHex } = await import('../../attest/src/bytes.ts');
  const tag = bytesToHex(crypto.getRandomValues(new Uint8Array(12)));
  if (p.image && (!m.images || !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(p.image))) throw new Error(m.images ? 'image must be a JPEG or PNG data URL' : `${m.id} does not read images`);
  const convo: ChatMessage[] = p.messages?.length ? p.messages : [{ role: 'user', content: p.question! }];
  const hasImage = convo.some((x) => Array.isArray(x.content) && x.content.some((y: any) => y?.type === 'image_url'));
  if (hasImage && !m.images) throw new Error(`${m.id} does not read images`);
  // U-docturn: one system message at the start (the tag and the caller's own leading ones), because several models refuse a second.
  let k = 0; while (convo[k]?.role === 'system' && typeof convo[k].content === 'string') k++;
  const lead = [...(p.cacheSalt === false ? [] : [saltLine(tag)]), ...convo.slice(0, k).map((x) => x.content as string)].join('\n\n');
  const wire: ChatMessage[] = [...(lead ? [{ role: 'system' as const, content: lead }] : []), ...convo.slice(k)];
  const sent: ChatMessage[] = p.image ? wire.map((x) => x.role === 'user' && typeof x.content === 'string' ? { role: 'user', content: [{ type: 'text', text: x.content }, { type: 'image_url', image_url: { url: p.image! } }] } : x) : wire;
  let text = '', reasoning = '', fin: any, cut = false;
  const called = new ToolCallReader();
  const maxTokens = p.maxTokens ? Math.min(p.maxTokens, m.maxOutput) : m.maxOutput;
  const effort = p.effort && m.quick && m.e2ee !== 'chutes-v1' ? p.effort : undefined;
  let held: string[] | undefined; // tokens the gateway released again (the retry below spends the same ones)
  const credits = async (bytes: number) => {
    // Blind tokens: r0 signs them without seeing them, so spending one cannot be linked to this request.
    const n = creditsFor(m.credits ?? 1, bytes, m.creditsPer64k);
    if (held?.length === n) return held;
    if (p.tokens) return (held = await p.tokens(n));
    const pend = await Promise.all(Array.from({ length: n }, () => prepareToken(b64urlDecode(c.issuerKey))));
    const r = await f((p.api ?? DEFAULT_API) + '/credits/free', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests: pend.map((t) => b64url(t.request)) }) });
    const j: any = await r.json().catch(() => ({}));
    if (r.status === 429) throw Object.assign(new Error(`${typeof j.error === 'string' && /^Today's free credits/.test(j.error) ? j.error : "Today's free credits are used up. They reset at 00:00 UTC. You can also use a code or buy credits."} Nothing was sent.`), { status: 429 });
    if (!r.ok) throw new Error(`could not get free credits: ${j.error ?? r.status}`);
    if (typeof j.remaining === 'number') try { p.onFreeLeft?.(j.remaining); } catch { /* a caller's bug must not lose the credits */ }
    return (held = await Promise.all(pend.map((t, i) => t.finalize(b64urlDecode(j.responses[i])))));
  };
  // Each provider has its own encryption to the key its enclave attested; the app picks it the same way.
  const { sealedChat } = await import('../../attest/src/sealedChat.ts');
  const { chutesChat } = await import('../../attest/src/chutesChat.ts');
  const cacheSecret = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const stream = () => {
    const id = v.identity!, common = { model: m.id, e2eeKey: id.e2eeKey!, messages: sent, maxTokens, signal: p.signal, credits, sampling: p.sampling, ...(effort ? { effort } : {}) };
    if (m.e2ee === 'chutes-v1') return chutesChat(o, { ...common, instanceId: id.instanceId ?? '', continuousUsage: true });
    if (m.e2ee === 'ehbp') return sealedChat(o, { ...common, providerModel: m.id.slice(m.id.indexOf('/') + 1), cacheSecret, kem: id.e2eeKem ?? 'xwing', host: id.host ?? '' });
    return privateChat(o, { ...common, pace: p.pace, ...(p.tap ? { tap: p.tap } : {}) });
  };
  // SALT-echo: an answer that starts by repeating the tag line shows without it; the receipt covers the raw text
  const echo = new EchoedTagFilter(); let shown = '';
  let respent = 0; // NIGHT-4a: retries after a credit the gateway had seen before
  for (let again = m.e2ee === 'chutes-v1'; ;again = false) {
    try {
      for await (const ev of stream()) {
        if (ev.delta) { text += ev.delta; const d = echo.push(ev.delta); shown += d; if (d) p.onDelta?.(d); }
        if (ev.reasoning) { reasoning += ev.reasoning; p.onReasoning?.(ev.reasoning); }
        const calls = called.push(ev.raw?.choices?.[0]?.delta?.tool_calls);
        if (calls.length) p.onToolCalls?.(calls);
        if (ev.raw?.choices?.[0]?.finish_reason === 'length') cut = true;
        if (ev.finish) fin = ev.finish;
      }
      { const d = echo.end(); shown += d; if (d) p.onDelta?.(d); }
      break;
    } catch (e: any) {
      // NIGHT-4a: the gateway refused a credit it had seen before (a copy of the credits file, or a list pasted twice).
      // It checks credits before anything goes to the model, so nothing was sent: the others in that set are asked
      // about later and come back if good, and the request goes again with the next credits, at most twice.
      if (e?.status === 402 && e?.message === 'token already spent' && p.tokens && held?.length && !text && !reasoning && !called.calls().length) {
        p.onUnanswered?.(held, e); held = undefined;
        if (respent++ < 2) continue;
        throw Object.assign(new Error(SPENT_TEXT), { status: 402, type: 'r0_error' });
      }
      // The provider moved the checked instance away before anything was sent to it: check the model again (a new
      // instance and key) and try once more, under the same rules as the first check.
      if (!again || e?.code !== 'chutes-instance-gone' || text || called.calls().length) { if (p.tokens && held?.length) p.onUnanswered?.(held, text || reasoning || called.calls().length ? { started: true } : e); throw e; }
      v = await verifyEnclave({ ...p, model: m.id });
      checks = checksOf(v);
      strictWhy = p.strict ? strictReason({ state: v.state, checks }) : undefined;
      if (v.state === 'failed' || !v.identity?.e2eeKey || strictWhy) { if (p.tokens && held?.length) p.onUnanswered?.(held, { notSent: true }); return { sent: false as const, model: m.id, verification: v, checks, keyLog: kl, ...(strictWhy ? { strict: strictWhy } : {}) }; }
    }
  }
  const toolCalls: ToolCall[] = called.calls();
  // Receipts record text messages; a message with an image gets none from the command line (the app records the image's hash).
  // The receipt covers the conversation as the caller sent it (its own system messages too), not the cache tag.
  const receipt = fin && p.receipt !== false && !p.image && !hasImage ? await makeReceipt(o, { ...v, keyLogHead: kl.head }, receiptMessages(convo, p.sampling?.tools), withCalls(text, toolCalls), fin, reasoning || undefined, p.sampling?.tools?.length ? ['tools'] : []) : undefined;
  return { sent: true as const, model: m.id, verification: v, checks, keyLog: kl, answer: shown, toolCalls, reasoning, receipt, relay: fin?.relay, usage: fin?.usage, /** the model stopped at its length limit */ cut };
}

/**
 * `r0 keys` (item 89): the relay keys with their lifetimes from the standard binary list
 * (application/ohttp-keys-ext-00), checked against /config and r0's public key log.
 */
/** Review 97g: the configuration and the key list are two requests; a daily rotation between them makes them differ
 *  once. In that case the whole check runs again one time, and that second result counts. */
export async function checkRelayKeys(o: Options & { now?: number } = {}) {
  const a = await checkRelayKeysOnce(o);
  if (a.ok || !a.checks.some((x) => x.id === 'keys-ext-config' && x.status === 'fail')) return a;
  return { ...(await checkRelayKeysOnce(o)), retried: true as const };
}
async function checkRelayKeysOnce(o: Options & { now?: number }) {
  const f = o.fetchImpl ?? fetch;
  const c = await config(o);
  const now = Math.floor((o.now ?? Date.now()) / 1000);
  const checks: Check[] = [];
  const add = (id: string, label: string, ok: boolean, detail: string) => checks.push({ id, label, status: ok ? 'pass' : 'fail', detail, by: ME } as Check);
  const r = await f((o.api ?? DEFAULT_API) + '/ohttp-keys-ext');
  const type = (r.headers.get('content-type') ?? '').split(';')[0].trim();
  const served = new Uint8Array(await r.arrayBuffer());
  let keys: ExtKey[] = [];
  let parsed = false;
  try { keys = parseExtKeyConfigList(served); parsed = r.ok && type === EXT_KEYS_TYPE; } catch { /* reported below */ }
  add('keys-ext-format', 'The key list is in the standard binary format', parsed,
    parsed ? `${EXT_KEYS_TYPE}, ${keys.length} keys` : `status ${r.status}, type ${type || 'none'}, ${served.length} bytes that do not parse`);
  const sameBytes = parsed && bytesToHex(served) === c.gatewayKeysExt;
  const offered = c.gatewayKeyConfigs ? parseKeyConfigList(hexToBytes(c.gatewayKeyConfigs)).map((k) => bytesToHex(serializeKeyConfig(k))) : [];
  const listed = keys.map((k) => bytesToHex(k.raw));
  const sameKeys = offered.length > 0 && offered.length === listed.length && offered.every((k) => listed.includes(k));
  add('keys-ext-config', 'The list matches the keys in r0\'s configuration', sameBytes && sameKeys,
    !sameBytes ? 'the list served differs from the one in /config' : !sameKeys ? 'the list does not name the same keys as /config' : 'same bytes, same keys');
  const json: any[] = Array.isArray(c.gatewayKeys) ? c.gatewayKeys : [];
  const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  const agree = keys.length > 0 && keys.every((k) => { const j = json.find((x) => x.id === k.config.keyId); return j && sec(j.notBefore) === k.notBefore && sec(j.expires) === k.expiration; });
  add('keys-ext-json', 'The lifetimes agree with the readable ones in /config', agree, agree ? 'not before and expiry agree to the second' : 'a key has different or missing lifetimes');
  const problems = keys.map((k) => lifetimeProblem(k, now)).filter(Boolean) as string[];
  add('keys-ext-now', 'Every key is inside its lifetime now', keys.length > 0 && !problems.length, problems.length ? problems.join('; ') : `checked at ${new Date(now * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC (5 minutes of clock skew allowed)`);
  const long = keys.map((k) => lifetimeTooLong(k)).filter(Boolean) as string[];
  add('keys-ext-max', 'No key lives longer than r0 promises (25 hours)', keys.length > 0 && !long.length, long.length ? long.join('; ') : 'every key states a start and an expiry at most 25 hours apart');
  const kl = await verifyKeyLog({ ...o, config: c });
  const logged = new Set(kl.entries.filter((e) => e.kind === 'ohttp-key').map((e) => e.value));
  const missing = listed.filter((k) => !logged.has(k));
  add('keys-ext-log', 'Every key is in r0\'s public key log', kl.ok && keys.length > 0 && !missing.length,
    !kl.ok ? `the key log check failed: ${kl.check?.detail ?? ''}` : missing.length ? `${missing.length} key(s) not in the log` : `${keys.length} of ${keys.length} in the log (${kl.head.size} entries)`);
  return {
    ok: checks.every((x) => x.status === 'pass'), checks,
    keys: keys.map((k) => ({ id: k.config.keyId, kem: k.config.kemId === 0x647a ? 'X25519 + ML-KEM-768' : k.config.kemId === 0x20 ? 'X25519' : `0x${k.config.kemId.toString(16)}`, notBefore: k.notBefore, expires: k.expiration, hoursLeft: k.expiration !== undefined ? Math.max(0, Math.round((k.expiration - now) / 360) / 10) : undefined })),
  };
}

/** Item 100: deletes the encrypted synced copy on r0's server with only the sync code, for a lost or stolen device.
 *  The request goes through the relay, sealed to a relay key that is first checked against r0's public key log. */
export async function syncDelete(o: Options & { code: string; keyLogSeen?: SeenHead }) {
  const k = syncKeys(o.code.trim()); // throws on a code that is not a sync code
  const c = await config(o);
  const kl = await verifyKeyLog({ ...o, seen: o.keyLogSeen, config: c });
  if (!kl.ok) return { deleted: false as const, sent: false as const, keyLog: kl, error: `the key log check failed (${kl.check?.detail ?? ''}), so the sync code was not sent` };
  const r = await ohttpJson(relayOpts(o, c), 'POST', '/sync/delete', { id: k.id, auth: k.auth });
  if (r.status === 200) return { deleted: true as const, sent: true as const, keyLog: kl };
  if (r.status === 404) return { deleted: false as const, sent: true as const, keyLog: kl, gone: true as const };
  return { deleted: false as const, sent: true as const, keyLog: kl, error: String(r.data?.error ?? `status ${r.status}`) };
}

/** Item 99: is this downloaded file (the r0 command line or relay) one r0 published? Checks r0's public key log, then
 *  looks for the file's SHA-256 among the logged downloads. */
export async function verifyDownload(o: Options & { bytes: Uint8Array; keyLogSeen?: SeenHead }) {
  const { createHash } = await import('node:crypto');
  const sha256 = createHash('sha256').update(o.bytes).digest('hex');
  const kl = await verifyKeyLog({ ...o, seen: o.keyLogSeen });
  // Review 105a: a failed witness check (a contradiction) fails the file too, not only a failed log check.
  const split = kl.witness?.status === 'fail';
  const hit = kl.ok && !split ? kl.entries.find((e) => e.kind === 'download' && e.value === sha256) : undefined;
  const check: Check = { id: 'download', label: "This file is a download r0 published in its public key log", by: ME,
    status: kl.ok && hit ? 'pass' : 'fail',
    detail: split ? `the witness check failed: ${kl.witness?.detail ?? ''}` : !kl.ok ? `the key log check failed: ${kl.check?.detail ?? ''}` : hit ? `SHA-256 ${sha256} logged ${hit.at}${hit.note ? ` as ${hit.note}` : ''}` : `SHA-256 ${sha256} is not in the log: do not run this file` } as Check;
  return { ok: check.status === 'pass', sha256, check, keyLog: kl };
}


export const CT_SEARCH = 'https://api.certspotter.com/v1/issuances';
/** Item 122: the certificates CT logs hold for `domain` (Cert Spotter's open API, following its `after` pages, at most
 *  20), or the same list from a file, judged against r0's verified key log. */
export async function ctCerts(o: Options & { domain?: string; list?: Issuance[]; keyLogSeen?: SeenHead }) {
  const f = o.fetchImpl ?? fetch;
  const domain = o.domain ?? new URL(o.api ?? DEFAULT_API).hostname;
  const kl = await verifyKeyLog({ ...o, seen: o.keyLogSeen });
  let list = o.list;
  if (!list) {
    list = [];
    let after = '', complete = false;
    // Review 124: match_wildcards, so a *.r0.computer certificate (valid for the name) is listed too.
    for (let page = 0; page < 50; page++) {
      const r = await f(`${CT_SEARCH}?domain=${encodeURIComponent(domain)}&match_wildcards=true&expand=dns_names${after ? `&after=${encodeURIComponent(after)}` : ''}`);
      if (!r.ok) throw new Error(`the CT search service answered ${r.status}${r.status === 429 ? ' (too many requests; try again later or use --from FILE)' : ''}`);
      const batch = await r.json();
      if (!Array.isArray(batch)) throw new Error('the CT search service sent an unreadable answer');
      list.push(...batch);
      const last = batch[batch.length - 1]?.id;
      if (!batch.length) { complete = true; break; }
      if (typeof last !== 'string' || last === after) throw new Error('the CT search service sent pages that do not advance');
      after = last;
    }
    // Pages run oldest first: a cut-off list would miss the newest certificates, the ones that matter.
    if (!complete) throw new Error('the CT search returned more than 50 pages; the list is incomplete, so nothing was judged');
  }
  const judged = kl.ok ? judgeIssuances(list, kl.entries) : [];
  const unsure = kl.ok ? cannotJudge(judged, kl.entries) : undefined;
  return { ok: kl.ok && !unsure && !judged.some((j) => j.status === 'not-r0'), domain, keyLog: kl, certificates: judged, cannotJudge: unsure };
}

/** Review 127: fetches /config once, directly, for later runs through --relay (`r0 save-config FILE`). */
export async function fetchConfig(o: Options) { return config({ ...o, savedConfig: undefined }); }

/** NIGHT-4a: shown when credits were refused as used three times in a row. */
export const SPENT_TEXT = 'r0 refused the credits sent: they had been used before (perhaps by another program, or a copy of the same credits file). Nothing was sent to the model and nothing more was charged. The others sent with them are checked with the gateway and come back if unused; add new credits or a code to go on';

/** NIGHT-4w: the listed models closest to a model id that is not listed: another letter case, the id without or with a
 *  provider prefix ("glm-5" for "zai/glm-5"), a missing or extra version part, or a typo of a few letters. At most 3. */
export function nearModels(want: string, ids: string[]): string[] {
  const w = want.trim().toLowerCase(), tail = (x: string) => x.toLowerCase().split('/').pop()!;
  const dist = (a: string, b: string) => { // edit distance, small strings
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[b.length];
  };
  const score = (id: string) => {
    const l = id.toLowerCase();
    if (l === w || tail(id) === tail(w)) return 0;
    if (l.includes(w) || w.includes(l) || tail(id).includes(tail(w)) || tail(w).includes(tail(id))) return 1;
    const d = dist(tail(id), tail(w));
    return d <= Math.max(2, Math.floor(tail(w).length / 4)) ? 1 + d : 99;
  };
  return ids.map((id) => [id, score(id)] as const).filter(([, n]) => n < 99).sort((a, b) => a[1] - b[1]).slice(0, 3).map(([id]) => id);
}
