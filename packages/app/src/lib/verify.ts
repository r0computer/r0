// Runs the attestation checks in the browser before anything is sent.
import { ohttpJson, relayedNras, fetchReport, OhttpKeyRefused } from '../../../attest/src/client.ts';
import { verifyMockReport, verifyMockEhbpReport } from '../../../attest/src/mock.ts';
import type { VerificationResult } from '../../../attest/src/types.ts';
import { parseBlocks, mergeBlocks, loggedBlocks, type EngineBlock } from '../../../attest/src/enginePolicy.ts';
import { bytesToHex, randomBytes, b64urlDecode } from '../../../attest/src/bytes.ts';
import { recorder, type Evidence } from '../../../attest/src/evidence.ts';
import { type Config, ohttp, API } from './api.ts';
import { keyLogCheck, lastKeyLog } from './keyLog.ts';
import * as vault from './vault.ts';
import { CHECK_MAX_AGE_MS } from './freshness.ts';
import { rememberCheck } from './lastChecks.ts';
import { traced } from '../../../attest/src/trace.ts';
import { plainNetError } from './netError.ts';
import { keptCompose, keepCompose, storeImportant } from './composeCache.ts';

/** U-identity-a: a deployed compose file through r0's relay; the verifier accepts it only when its SHA-256 is the signed one. */
/** SA-firstload: a copy kept on this device is used when it has the signed hash (composeCache.ts). */
/** The same file at the same commit is asked for only once at a time (one deployment can log it several times). */
const composeInflight = new Map<string, Promise<Uint8Array>>();
export const composeFetcher = (o: ReturnType<typeof ohttp>) => async (repo: string, commit: string, file: string, sha?: string): Promise<Uint8Array> => {
  const kept = keptCompose(sha);
  if (kept) return kept;
  const key = JSON.stringify([repo, commit, file]);
  let p = composeInflight.get(key);
  if (!p) {
    p = (async () => {
      const r = await ohttpJson<{ data?: string }>(o, 'POST', '/attest/compose-file', { repo, commit, file });
      if (r.status !== 200 || typeof r.data?.data !== 'string') throw new Error(`compose file: ${r.status}`);
      return b64urlDecode(r.data.data);
    })().finally(() => composeInflight.delete(key));
    composeInflight.set(key, p);
  }
  const bytes = await p;
  keepCompose(sha, bytes);
  return bytes;
};

export interface RegistryEntry { model: string; measurement: string; network?: string; txHash?: string; recordId?: number; explorer?: string; state: string; verifiedAt: string }
export interface Verified extends VerificationResult { registry?: RegistryEntry; chainNote?: string; keyLogHead?: { size: number; root: string }; evidence?: Evidence;
  /** U-unreached: the check could not run (relay busy, provider or network down); it did not find a problem. The state
   *  is still 'failed', so nothing is sent; only the wording differs and the check is tried again. */
  unreached?: boolean }

const cache = new Map<string, Verified>();
/** Same as near.ts newNonce; kept here so the hardware verifiers load only when a check runs (U4: smaller first load). */
export function newNonce(): string { return bytesToHex(randomBytes(32)); }
/** U4: the verifier code (Intel/AMD/NVIDIA checks, about half a megabyte) loads on first use; prefetchVerifier starts
 *  that download early (while the intro or lock screen is shown) without running anything. */
const loadVerifier = () => Promise.all([import('../../../attest/src/near.ts'), import('../../../attest/src/dcap.ts'), import('../../../attest/src/nvidia.ts'), import('../../../attest/src/dstackSnp.ts')]);
export function prefetchVerifier(): Promise<unknown> { return loadVerifier().catch(() => {}); }
const MAX_AGE = CHECK_MAX_AGE_MS;

export function cachedVerification(model: string): Verified | undefined { return cache.get(model); }

/** U-regchain: measurements of `model` recorded on `network`, only when that is a public chain (never a local fork). */
export function knownOn(entries: Pick<RegistryEntry, 'model' | 'measurement' | 'network'>[], model: string, network: string): Set<string> {
  const pub = network === 'base' || network === 'base-sepolia';
  return new Set(pub ? entries.filter((e) => e.model === model && e.network === network).map((e) => e.measurement) : []);
}

async function registry(c: Config): Promise<RegistryEntry[]> {
  try { const r = await fetch(API + '/registry', { credentials: 'omit' }); return r.ok ? (await r.json()).entries : []; } catch { return []; }
}

/** r0's emergency list of blocked inference builds, fetched through the relay. It can only add blocks; when it cannot
 *  be loaded the built-in list still applies and the check says so. */
let blocksCache: { at: number; blocks: EngineBlock[] } | undefined;
async function servedBlocks(o: ReturnType<typeof ohttp>): Promise<EngineBlock[] | undefined> {
  if (blocksCache && Date.now() - blocksCache.at < MAX_AGE) return blocksCache.blocks;
  try {
    const r = await ohttpJson(o, 'GET', '/policy/blocks');
    if (r.status !== 200) return blocksCache?.blocks;
    blocksCache = { at: Date.now(), blocks: parseBlocks(r.data) };
    return blocksCache.blocks;
  } catch { return blocksCache?.blocks; }
}

/** The log only grows, so the blocks from the last verified log stay in force on this device until a verified log
 *  shows their unblock, even when the log cannot be loaded. */
const KEPT_BLOCKS = 'r0-logged-blocks';
export function keepLoggedBlocks(b: EngineBlock[]): EngineBlock[] { storeImportant(KEPT_BLOCKS, JSON.stringify(b)); return b; }
export function keptLoggedBlocks(): EngineBlock[] | undefined {
  try { const v = localStorage.getItem(KEPT_BLOCKS); return v === null ? undefined : parseBlocks(JSON.parse(v)); } catch { return undefined; }
}

const inflight = new Map<string, Promise<Verified>>();

/** U-speed: renew a check this long before it runs out, so the next message finds a fresh one. */
export const RENEW_MARGIN_MS = 2 * 60_000;
/** U-speed: true when `model` has no check yet, or its last one (passed or failed) is within RENEW_MARGIN_MS of
 *  CHECK_MAX_AGE_MS, and none is running. The renewal is a full new check with a new nonce, never a shortcut. */
export function needsRenewal(model: string, now = Date.now(), margin = RENEW_MARGIN_MS): boolean {
  if (inflight.has(model)) return false;
  const hit = cache.get(model);
  return !hit || now - Date.parse(hit.verifiedAt) >= MAX_AGE - margin;
}
/** Tests may renew earlier (r0-renew-margin-ms), never later: the margin only grows, up to the whole lifetime. */
export function renewMargin(): number {
  let t = 0; try { t = Number(localStorage.getItem('r0-renew-margin-ms')) || 0; } catch { /* storage blocked */ }
  return Math.min(MAX_AGE, Math.max(RENEW_MARGIN_MS, t));
}
/** U-speed: start that renewal (undefined when none is needed). */
export function renewCheck(c: Config, model: string, now = Date.now(), margin = renewMargin()): Promise<Verified> | undefined {
  return needsRenewal(model, now, margin) ? verifyModel(c, model, true) : undefined;
}

export async function verifyModel(c: Config, model: string, force = false): Promise<Verified> {
  const hit = cache.get(model);
  const running = inflight.get(model);
  if (running && !force) return running;
  if (hit && !force && Date.now() - Date.parse(hit.verifiedAt) < MAX_AGE && hit.state !== 'failed') {
    if (!needsVault.has(hit) || !vault.isUnlocked()) return hit;
    const p = finishAfterUnlock(c, model, hit).finally(() => inflight.delete(model));
    inflight.set(model, p);
    return p;
  }
  const p = runVerify(c, model).finally(() => inflight.delete(model));
  inflight.set(model, p);
  return p;
}

async function runVerify(c: Config, model: string): Promise<Verified> {
  const o = ohttp(c);
  const nonce = newNonce();
  let rep;
  // U4: what the check needs besides the report is fetched at the same time as the report, not after it.
  const registryP = traced(model + ' registry', registry(c)), blocksP = traced(model + ' blocks', servedBlocks(o)), klP = traced(model + ' keylog', keyLogCheck(c)).catch(() => undefined);
  const verifierP = traced(model + ' load verifier', loadVerifier()); verifierP.catch(() => {}); // started with the report; awaited below
  try { rep = { data: await traced(model + ' report', fetchReport(o, model, nonce)) }; }
  catch (e: any) {
    // SA-pqdown: this device refused r0's relay key setup (e.g. no post-quantum key): a finding, shown as blocked with its reason
    if (e instanceof OhttpKeyRefused) {
      const f: Verified = { state: 'failed', provider: c.provider, model, nonce, verifiedAt: new Date().toISOString(), summary: 'Blocked: ' + e.message, checks: [{ id: 'reach', label: "Check r0's relay encryption key before sending", status: 'fail', detail: e.message, by: 'your device' }] };
      cache.set(model, f); return f;
    }
    const f: Verified = { state: 'failed', provider: c.provider, model, nonce, verifiedAt: new Date().toISOString(), summary: 'Could not reach the enclave: nothing was sent', checks: [{ id: 'reach', label: 'Fetch the enclave report through the r0 relay', status: 'fail', detail: plainNetError(e), by: 'your device' }], unreached: true };
    cache.set(model, f); return f; // the last passing check stays remembered: this one says nothing about the enclave
  }
  let v: Verified;
  let notChecked: ((v: Verified) => string | undefined) | undefined; // U-nraskey (NEAR reports only)
  const lost = new Set<string>(); // checks whose own data could not be fetched
  const fetching = (id: string, call: () => ReturnType<typeof ohttpJson>) => call().then((r) => { if (r.status === 429 || r.status >= 500) lost.add(id); return r; }, (e) => { lost.add(id); throw e; });
  // Everything checked here is kept as evidence, so the same check can be redone later, offline (r0 verify-evidence).
  const evidence = (format: Evidence['format'], extra: Partial<Evidence> = {}): Evidence => ({ v: 1, kind: 'r0-attestation-evidence', format, provider: v.provider, model, nonce, capturedAt: v.verifiedAt, report: rep.data, ...extra });
  if (rep.data?.mock) { v = rep.data.kind === 'ehbp' ? verifyMockEhbpReport(rep.data, nonce, model) : verifyMockReport(rep.data, nonce, model); v.evidence = evidence(rep.data.kind === 'ehbp' ? 'mock-ehbp' : 'mock'); }
  else if (typeof rep.data?.document === 'string') { v = await verifyTinfoil(rep.data, nonce, model); v.evidence = evidence('tinfoil'); }
  else {
    const [[{ verifyNearReport }, { relayedFetcher, perPlatform }, { verifyNrasResponse, nrasAnswer, nrasNotChecked }, { relayedAmdFetcher }], entries, served, klFirst] = await Promise.all([verifierP, registryP, blocksP, klP]);
    notChecked = nrasNotChecked;
    // Blocks in r0's public key log apply even if r0's served list leaves them out (the log is checked by this browser).
    const logEntries = klFirst && klFirst.status !== 'fail' ? lastKeyLog()?.entries : undefined;
    const engineBlocks = logEntries ? mergeBlocks(served, keepLoggedBlocks(loggedBlocks(logEntries))) : mergeBlocks(served, keptLoggedBlocks(), true);
    const rec = recorder(perPlatform(relayedFetcher((quote) => fetching('intel', () => ohttpJson(o, 'POST', '/attest/collateral', { quote })))), {
      fetch: async (payload) => {
        const r = await relayedNras(o, payload);
        return { response: nrasAnswer(r.status, r.body), jwks: r.jwks };
      },
      verify: (response, jwks, n) => verifyNrasResponse(response, jwks, n),
    }, relayedAmdFetcher((path) => fetching('amd', () => ohttpJson(o, 'GET', path))));
    v = await traced(model + ' verify near', verifyNearReport(rep.data, {
      nonce, model, engineBlocks, fetchCollateral: rec.fetchCollateral, verifyGpu: rec.verifyGpu, fetchAmd: rec.fetchAmd,
      fetchComposeFile: composeFetcher(o), // U-identity-a
      // U-regchain: records count only on the public chain r0 records on now (Base since MAIN1, Base Sepolia before).
      knownMeasurements: knownOn(entries, model, c.chain.network), registryChain: c.chain.network === 'base' ? 'Base' : 'Base Sepolia',
    }));
    v.evidence = evidence('near', rec.captured());
    if (v.identity) v.registry = entries.find((e) => e.model === model && e.measurement === v.identity!.measurement);
  }
  await traced(model + ' apply keylog', applyKeyLog(c, v));
  v.chainNote = c.chain.note;
  if (onlyUnreached(v, lost)) v.unreached = true;
  // U-nraskey: NVIDIA refused r0 (its service now wants an API key): the GPUs are not checked, which is not a failed
  // enclave. "Not checked yet", and nothing is sent until NVIDIA checks them again. Any real failure stays a failure.
  if (notChecked?.(v)) v.unreached = true;
  cache.set(model, v);
  if (v.state !== 'demo' && !v.unreached) rememberCheck(model, v); // P3: labels the picker at the next start; never used to send
  return v;
}

/** True when every failed check failed only because its data could not be fetched. The deploy log's own quote ('code')
 *  uses the same Intel data, so it may fail along with it, never alone. Any other failed check is a real failure. */
export function onlyUnreached(v: Pick<Verified, 'state' | 'checks'>, lost: Set<string>): boolean {
  const failed = v.checks.filter((c) => c.status === 'fail').map((c) => c.id);
  return v.state === 'failed' && failed.some((id) => lost.has(id)) && failed.every((id) => lost.has(id) || id === 'code');
}

/** U4: checks made on the lock screen could not compare your other devices' key log heads (they are in the vault).
 *  Such a result is never used to send as it is: once the vault is open the key log part is applied again. */
const needsVault = new WeakSet<Verified>();
async function finishAfterUnlock(c: Config, model: string, v: Verified): Promise<Verified> {
  await applyKeyLog(c, v);
  if (cache.get(model) === v && v.state !== 'demo') rememberCheck(model, v);
  return v;
}

async function applyKeyLog(c: Config, v: Verified): Promise<void> {
  // r0's own keys (relay, credits, receipts) must be in its public key log; a contradiction stops sending.
  const kl = await keyLogCheck(c);
  const wc = kl.status !== 'fail' ? lastKeyLog()?.witness : undefined;
  const dc = kl.status !== 'fail' ? lastKeyLog()?.devices : undefined;
  v.checks = [...v.checks.filter((x) => x.id !== 'keylog' && x.id !== 'witness' && x.id !== 'devices'), kl, ...(wc ? [wc] : []), ...(dc ? [dc] : [])];
  const head = lastKeyLog()?.head;
  const bad = [kl, wc, dc].find((x) => x?.status === 'fail');
  if (!bad && head) v.keyLogHead = { size: head.size, root: head.root };
  if (bad) { v.state = 'failed'; v.summary = bad === kl ? 'Key log check failed: nothing was sent' : bad === wc ? 'A witness saw a different key log: nothing was sent' : 'Your other device saw a different key log: nothing was sent'; }
  else if ([kl, wc, dc].some((x) => x?.status === 'warn') && v.state === 'verified') { v.state = 'degraded'; v.summary = 'Partly verified (see details)'; }
  if (kl.status !== 'fail' && lastKeyLog()?.devicesSkipped) needsVault.add(v); else needsVault.delete(v);
}

/** Verifies every model, current one first, reporting each result as it lands. P3: two at a time (one after another
 *  made the last model wait for all others on slow phones); still bounded, to keep load on the provider and the GPU
 *  attestation service low. U5: the current model is checked alone first; on a slow phone link a second report
 *  downloading at the same time doubled the wait for the one model the user is about to write to. */
export const VERIFY_CONCURRENCY = 2;
/** U-lane: a Chutes report takes 5-15 s to be made (up to 31 s for models with many instances, U-slowev) (the wait is at the provider, almost no work or download here), so
 *  eight of them two at a time took a minute and held up nothing but themselves. They get their own lane beside the other
 *  rows. r0's gateway fetches at most 6 at once for everybody, so one device takes 4. */
export const SLOW_CONCURRENCY = 4;
const slowReport = (id: string) => id.startsWith('chutes/');
/** P3e: each entry is one picker row: a model id, or the routes of the same model at several providers in the order to
 *  try. Only the first route of a row is checked; the next one only when that check does not pass. So a page load
 *  checks one route per model, not every route (24 routes made one load use half of a relay's per-address limit). */
/** U-unreached: rows whose every route could not be reached are tried once more after this wait (the relay's limit is per
 *  minute). Returns how many rows still could not be checked. */
export const UNREACHED_WAIT_MS = 30_000;
export async function verifyAll(c: Config, rows: (string | string[])[], onEach: (id: string, v: Verified) => void, first?: string, run = verifyModel, waitMs = UNREACHED_WAIT_MS): Promise<number> {
  let missed: string[][] = [];
  const groups = rows.map((r) => (typeof r === 'string' ? [r] : r.slice())).filter((g) => g.length);
  const row = async (g: string[]) => {
    let unreached = g.length > 0;
    for (const id of g) {
      let v: Verified | undefined;
      try { v = await run(c, id); onEach(id, v); } catch { /* verifyModel reports failures as results */ }
      if (v && pickable(v)) return;
      if (!v?.unreached) unreached = false;
    }
    if (unreached) missed.push(g);
  };
  const fi = first ? groups.findIndex((g) => g.includes(first)) : -1;
  if (fi >= 0) { const [g] = groups.splice(fi, 1); await row([first!, ...g.filter((x) => x !== first)]); }
  const lane = (q: string[][], n: number) => Array.from({ length: Math.min(n, q.length) }, async () => { for (let g = q.shift(); g !== undefined; g = q.shift()) await row(g); });
  const pass = (gs: string[][]) => Promise.all([...lane(gs.filter((g) => !slowReport(g[0])), VERIFY_CONCURRENCY), ...lane(gs.filter((g) => slowReport(g[0])), SLOW_CONCURRENCY)]);
  await pass(groups);
  if (missed.length) {
    const again = missed; missed = [];
    await new Promise((ok) => setTimeout(ok, waitMs));
    await pass(again);
  }
  return missed.length;
}

/** P3e: the picker rows to check, each with its routes in the order to try: a route with a full server check first,
 *  then a partly passed one, then one without; cheaper first among equals; catalog order otherwise. */
export function checkRows<M extends { id: string; weights?: string; checkedAt?: string; checkedPartly?: boolean; credits?: number }>(models: M[]): string[][] {
  const rank = (m: M) => (m.checkedAt ? (m.checkedPartly ? 1 : 0) : 2);
  const by = new Map<string, M[]>();
  for (const m of models) { const k = (m.weights || m.id).toLowerCase(); (by.get(k) ?? by.set(k, []).get(k)!).push(m); }
  return [...by.values()].map((g) => g.map((m, i) => ({ m, i })).sort((a, b) => rank(a.m) - rank(b.m) || (a.m.credits ?? 1) - (b.m.credits ?? 1) || a.i - b.i).map((x) => x.m.id));
}

/** Picker rule: only models whose attestation verified (or the labelled demo model) are offered. */
/** U-nraskey: the reason a check that did not run gives, when it is a specific one (NVIDIA refused r0). */
export const NOT_CHECKED = 'Not checked yet: ';
export function notCheckedWhy(v?: Pick<Verified, 'unreached' | 'summary'>): string | undefined {
  return v?.unreached && v.summary?.startsWith(NOT_CHECKED) ? v.summary.slice(NOT_CHECKED.length) : undefined;
}

export function pickable(v?: Verified): boolean { return !!v && (v.state === 'verified' || v.state === 'degraded' || v.state === 'demo'); }

/** Which models the picker shows: verified (or demo) ones, ones still being checked, and the current one whatever its state.
 *  Models whose attestation failed are hidden and counted. Closed models never get here (openModelsOnly runs first). */
export function pickerModels<M extends { id: string }>(models: M[], vmap: Record<string, Verified | undefined>, current: string): { shown: M[]; hidden: number } {
  const shown = models.filter((m) => m.id === current || !vmap[m.id] || vmap[m.id]!.unreached || pickable(vmap[m.id]));
  return { shown, hidden: models.length - shown.length };
}

/** Tinfoil's verifier is large: loaded only when a Tinfoil attestation is checked. */
async function verifyTinfoil(data: any, nonce: string, model: string): Promise<Verified> {
  const { verifyTinfoilDocument } = await import('../../../attest/src/tinfoil.ts');
  return verifyTinfoilDocument(data, nonce, model);
}

/** P6b: a directly reached provider's instance, checked with the full verifier (Intel and NVIDIA through the relay). */
async function verifyChutesProvider(c: Config, data: any, nonce: string): Promise<Verified> {
  const o = ohttp(c);
  const [{ verifyNearReport }, { relayedFetcher, perPlatform }, { verifyNrasResponse, nrasAnswer }, { relayedAmdFetcher }] = await loadVerifier();
  const rec = recorder(perPlatform(relayedFetcher((quote) => ohttpJson(o, 'POST', '/attest/collateral', { quote }))), {
    fetch: async (payload) => { const r = await relayedNras(o, payload); return { response: nrasAnswer(r.status, r.body), jwks: r.jwks }; },
    verify: (response, jwks, n) => verifyNrasResponse(response, jwks, n),
  }, relayedAmdFetcher((path) => ohttpJson(o, 'GET', path)));
  return verifyNearReport(data, { nonce, model: data.model, engineBlocks: [], fetchCollateral: rec.fetchCollateral, verifyGpu: rec.verifyGpu, fetchAmd: rec.fetchAmd });
}

/** Checks a provider's attestation even when it answers nothing yet (public attestation). Not cached. */
export async function verifyProvider(c: Config, provider: string): Promise<Verified> {
  const nonce = newNonce();
  try {
    const rep = await ohttpJson(ohttp(c), 'GET', `/attest/provider?provider=${encodeURIComponent(provider)}&nonce=${nonce}`);
    if (rep.status !== 200) throw new Error(rep.data?.error ?? `status ${rep.status}`);
    if (rep.data?.mock) return rep.data.kind === 'ehbp' ? verifyMockEhbpReport(rep.data, nonce, rep.data.model) : verifyMockReport(rep.data, nonce, rep.data.model);
    if (rep.data?.provider === 'chutes' && rep.data?.evidence) return await verifyChutesProvider(c, rep.data, nonce);
    return await verifyTinfoil(rep.data, nonce, 'router');
  } catch (e: any) {
    return { state: 'failed', provider, model: '', nonce, verifiedAt: new Date().toISOString(), summary: 'Could not check this provider right now', checks: [{ id: 'reach', label: 'Fetch the attestation through the r0 relay', status: 'fail', detail: String(e?.message ?? e).slice(0, 200), by: 'your device' }] };
  }
}

/** P2: models grouped by family (publisher), families in order of first appearance, catalog order kept inside each. */
export function groupByFamily<M extends { id: string; family?: string }>(models: M[]): { family: string; models: M[] }[] {
  const groups = new Map<string, M[]>();
  for (const m of models) {
    const f = m.family || familyOf(m.id);
    (groups.get(f) ?? groups.set(f, []).get(f)!).push(m);
  }
  return [...groups].map(([family, models]) => ({ family, models }));
}
/** Family from the id's publisher when the gateway gave none ("Qwen/Qwen3-..." -> "Qwen"). */
export function familyOf(id: string): string {
  const p = id.includes('/') ? id.slice(0, id.indexOf('/')) : 'Other';
  return ({ 'deepseek-ai': 'DeepSeek', 'z-ai': 'GLM', zai: 'GLM', moonshotai: 'Kimi', 'meta-llama': 'Llama', openai: 'OpenAI', 'mistralai': 'Mistral', tinfoil: 'Other' } as Record<string, string>)[p] ?? p;
}
/** Context size for people: 16k, 262k, 1M. */
export function contextLabel(tokens: number): string {
  if (!(tokens > 0)) return '?';
  if (tokens >= 1_000_000 || tokens === 1 << 20) return `${+(tokens / (1 << 20)).toFixed(1)}M`;
  return `${Math.round(tokens / 1024)}k`;
}
