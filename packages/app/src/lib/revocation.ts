// Revocation watch: once a day, re-judge the attestation evidence kept for past answers (lib/evidence.ts) as of today,
// with fresh Intel collateral and r0's current list of blocked inference builds. If an enclave that answered you no
// longer passes (for example Intel revoked its platform's firmware level, or its inference engine was found
// vulnerable), its answers are flagged. Collateral travels through the relay like any check; a check that cannot get
// collateral is "not checked", never "revoked".
import * as vault from './vault.ts';
import { ohttpJson } from '../../../attest/src/client.ts';
import { replayEvidence, type Evidence } from '../../../attest/src/evidence.ts';
import { keyLogCheck, lastKeyLog } from './keyLog.ts';
import { keepLoggedBlocks, keptLoggedBlocks } from './verify.ts';
import { parseBlocks, mergeBlocks, loggedBlocks, type EngineBlock } from '../../../attest/src/enginePolicy.ts';
import { type Config, ohttp } from './api.ts';
import { loadEvidence } from './evidence.ts';
import { storeImportant } from './composeCache.ts';

const RESULTS = 'revocation-results';
const LAST = 'r0-revocation-at';
export const EVERY_MS = 24 * 3600_000;
/** Checks that a later revocation can turn from passing to failing. */
const WATCHED = new Set(['intel', 'quote', 'engine', 'code', 'gpu']);

export interface RecheckResult { state: 'ok' | 'revoked' | 'unchecked'; at: string; reason?: string }
export interface RecheckState { checkedAt?: string; results: Record<string, RecheckResult> }

export async function recheckState(): Promise<RecheckState> {
  if (!vault.isUnlocked()) return { results: {} };
  return (await vault.get<RecheckState>(RESULTS)) ?? { results: {} };
}

/** Re-judges one piece of evidence today. Pure apart from the given fetchers (tested directly). */
export async function recheckOne(e: Evidence, fetchCollateral: (q: Uint8Array) => Promise<unknown>, engineBlocks: EngineBlock[] | undefined, nowMs = Date.now()): Promise<RecheckResult> {
  const at = new Date(nowMs).toISOString();
  if (e.format !== 'near') return { state: 'unchecked', at, reason: e.format === 'tinfoil' ? 'this provider\'s documents are time-bound; re-checked on every new answer' : 'simulated enclave' };
  let fetchFailed = '';
  const fc = async (q: Uint8Array) => { try { return await fetchCollateral(q); } catch (err: any) { fetchFailed = String(err?.message ?? err); throw err; } };
  const then = await replayEvidence(e);
  const now = await replayEvidence(e, { at: 'now', nowMs, fetchCollateral: fc, engineBlocks });
  if (fetchFailed) return { state: 'unchecked', at, reason: `fresh collateral unavailable (${fetchFailed.slice(0, 80)})` };
  const newly = now.checks.filter((c) => WATCHED.has(c.id) && c.status === 'fail' && then.checks.find((x) => x.id === c.id)?.status !== 'fail');
  if (newly.length) return { state: 'revoked', at, reason: newly.map((c) => `${c.label}${c.detail ? `: ${c.detail}` : ''}`).join('; ').slice(0, 300) };
  return { state: 'ok', at };
}

let running: Promise<RecheckState> | undefined;

/** Re-checks every kept evidence record if a day has passed (or force). Returns the stored state. */
export function recheckDue(c: Config, force = false): Promise<RecheckState> {
  if (running) return running;
  running = run(c, force).finally(() => { running = undefined; });
  return running;
}

async function run(c: Config, force: boolean): Promise<RecheckState> {
  const prev = await recheckState();
  if (!vault.isUnlocked()) return prev;
  const last = Number(localStorage.getItem(LAST) ?? 0);
  if (!force && Date.now() - last < EVERY_MS) return prev;
  const index = (await vault.get<{ nonce: string }[]>('evidence-index')) ?? [];
  if (!index.length) return prev;
  const o = ohttp(c);
  const { relayedFetcher } = await import('../../../attest/src/dcap.ts'); // U4: not on the first screen's path
  const fetchCollateral = relayedFetcher((quote) => ohttpJson(o, 'POST', '/attest/collateral', { quote }));
  let blocks: EngineBlock[] | undefined;
  try { const b = await ohttpJson(o, 'GET', '/policy/blocks'); if (b.status === 200) blocks = parseBlocks(b.data); } catch { /* built-in list */ }
  // Blocks in r0's public key log count even if the served list drops them (removing one takes a logged unblock).
  try { const kl = await keyLogCheck(c); const ents = kl.status !== 'fail' ? lastKeyLog()?.entries : undefined; blocks = ents ? mergeBlocks(blocks, keepLoggedBlocks(loggedBlocks(ents))) : mergeBlocks(blocks, keptLoggedBlocks(), true); } catch { /* served or built-in list */ }
  const results: Record<string, RecheckResult> = {};
  for (const { nonce } of index) {
    const e = await loadEvidence(nonce);
    if (!e) continue;
    try { results[nonce] = await recheckOne(e, fetchCollateral, blocks); }
    catch (err: any) { results[nonce] = { state: 'unchecked', at: new Date().toISOString(), reason: String(err?.message ?? err).slice(0, 120) }; }
    // Once revoked, it stays flagged: a later run cannot clear it, because the block list it uses comes from r0.
    if (prev.results[nonce]?.state === 'revoked') results[nonce] = prev.results[nonce];
  }
  const state: RecheckState = { checkedAt: new Date().toISOString(), results };
  await vault.put(RESULTS, state);
  storeImportant(LAST, String(Date.now())); // SA-quota: a full store no longer throws after the results are saved
  return state;
}

export function revokedCount(s: RecheckState): number { return Object.values(s.results).filter((r) => r.state === 'revoked').length; }
