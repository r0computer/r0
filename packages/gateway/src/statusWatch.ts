// Public status: every 30 minutes the gateway verifies each offered model's enclave attestation (and the public
// attestation of providers that answer nothing yet) with the same code the browser runs, and keeps 7 days of results.
// This is r0's own observation; the status page also lets anyone run the check in their own browser.
import { askAgain, retryAfterOf } from './upstream/evidenceDesk.ts';
import type { EngineBlock } from '../../attest/src/enginePolicy.ts';
import fs from 'node:fs';
import { newNonce } from '../../attest/src/near.ts';
import type { KdsFetcher } from './amdKds.ts';
import { fullCheck } from './fullCheck.ts';
import type { VerificationResult } from '../../attest/src/types.ts';
import type { Upstream } from './upstream/types.ts';
import { json, type Handler } from './types.ts';
import { EAR_PROFILE } from '../../attest/src/ear.ts';
import { statusFeed } from './statusFeed.ts';
import { log } from './log.ts';
import { diffLog, markOf, actionLine, type DeployLog, type LogMark } from '../../attest/src/deployLog.ts';

/** `notes`: degraded with provider-side notes only, the same rule the app uses (APP-rest point 5, attest/src/oneWord.ts). */
export interface StatusPoint { t: string; state: VerificationResult['state'] | 'unreachable'; m?: string; why?: string; notes?: boolean }
import { notesOnly } from '../../attest/src/oneWord.ts';
/** A change in the measured software of a target, seen between two of r0's checks. */
export interface StatusChange { t: string; what: ChangeField; from: string; to: string }
import { identityFacts, type ChangeField } from '../../attest/src/facts.ts';
export { identityFacts, type ChangeField };
const CONFIRM_TWICE: ChangeField[] = ['intel'];
/** Item 150: a deploy-log event of one enclave instance, seen between two of r0's checks. */
export interface LogEvent { t: string; instance: string; kind: 'grew' | 'restarted'; count: number; addedCount?: number; added?: string[]; before?: number; since: string; /** 'restarted' seen again within a day */ repeats?: number; last?: string }
export interface StatusTarget { id: string; name: string; provider: string; kind: 'model' | 'provider'; points: StatusPoint[]; changes?: StatusChange[]; seen?: Partial<Record<ChangeField, string>>; /** a new value seen once, waiting for a second round */ pending?: Partial<Record<ChangeField, string>>;
  /** SA-flap: per field, each accepted value and when r0 last saw it (kept RECENT_MS). A model served by several
   *  enclaves answers from a different one each round; moving between values seen in the last day is not a change. */
  recent?: Partial<Record<ChangeField, Record<string, string>>>;
  /** U-variants: each enclave measurement accepted in the last 7 days, with first/last seen and the firmware seen with it. */
  variants?: Record<string, Variant>;
  /** Item 150: per enclave instance, the length and hash-chain head of its attested deploy log as r0 last saw it (`at` = last seen). */
  logMarks?: Record<string, LogMark>; logEvents?: LogEvent[]; /** instances whose last log was too long to compare */ logUncompared?: Record<string, { at: string }> }

/** U-variants: one enclave software set of a model (public as short facts). */
export interface Variant { first: string; last: string; gpu?: string; tdx?: string; snp?: string }
const VARIANT_FIELDS = ['gpu', 'tdx', 'snp'] as const, MAX_VARIANTS = 16;
const MAX_CHANGES = 100, RECENT_MS = 24 * 3600_000, MAX_RECENT = 16;
const MAX_LOG_EVENTS = 50, MAX_INSTANCES = 64, MAX_ADDED = 10, MARK_KEEP_MS = 30 * 24 * 3600_000, KEY_MAX = 100, LINE_MAX = 300, REPEAT_MS = 24 * 3600_000;

/** Provider-written text as one plain line: no control, format or direction characters (which could reorder or hide
 *  text), single spaces, bounded length. Review 151. */
export const plainLine = (s: string, n = LINE_MAX) => s.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\ufff0-\uffff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** Compares an instance's attested deploy log with the mark r0 kept for it. The first sight of an instance is its
 *  baseline (no event); a longer log that continues the mark lists the new entries; a log that does not continue it is
 *  an event of its own (repeats for the same instance within a day are counted on that event, not added). A log too
 *  long to hash-chain drops the instance's mark and is counted as not compared. */
export function trackLog(cur: StatusTarget, dl: DeployLog, t: string, keepFrom: number): LogEvent | undefined {
  const marks = (cur.logMarks ??= {});
  const key = dl.instance.slice(0, KEY_MAX);
  const mark = marks[key];
  const now = markOf(dl, t);
  const prune = (r: Record<string, { at: string }>) => {
    for (const [k, m] of Object.entries(r)) if (Date.parse(m.at) < keepFrom) delete r[k];
    const ids = Object.keys(r);
    if (ids.length > MAX_INSTANCES) for (const k of ids.sort((a, b) => r[a].at.localeCompare(r[b].at)).slice(0, ids.length - MAX_INSTANCES)) delete r[k];
  };
  if (!now) { delete marks[key]; (cur.logUncompared ??= {})[key] = { at: t }; prune(cur.logUncompared); return undefined; }
  if (cur.logUncompared) delete cur.logUncompared[key];
  const d = diffLog(mark, dl);
  marks[key] = now;
  prune(marks);
  if (!d || (d.kind !== 'grew' && d.kind !== 'restarted')) return undefined;
  if (d.kind === 'restarted') {
    const prev = [...(cur.logEvents ?? [])].reverse().find((e) => e.instance === key);
    if (prev?.kind === 'restarted' && Date.parse(t) - Date.parse(prev.t) < REPEAT_MS) { prev.repeats = (prev.repeats ?? 1) + 1; prev.last = t; return undefined; }
  }
  const ev: LogEvent = d.kind === 'grew'
    ? { t, instance: key, kind: 'grew', count: d.count, addedCount: d.addedCount, added: d.added.slice(-MAX_ADDED).map((a) => plainLine(actionLine(a))), since: d.since }
    : { t, instance: key, kind: 'restarted', count: d.count, before: d.before, since: d.since };
  (cur.logEvents ??= []).push(ev);
  return ev;
}

/** The identity facts r0 tracks for changes, from a verification result. Only fields the result proved are used. */

const KEEP_MS = 7 * 24 * 3600_000;

export class StatusWatch {
  targets: Record<string, StatusTarget> = {};
  lastRun?: string;
  /** Latest signed attestation result (EAR JWT) per target; dropped when a round cannot reach the target. */
  ears: Record<string, string> = {};
  constructor(private upstream: Upstream, private file?: string, private opts: { fetchImpl?: typeof fetch; now?: () => number; verifyTinfoil?: (data: any, nonce: string) => Promise<VerificationResult>; engineBlocks?: () => EngineBlock[]; ear?: { sign: (v: VerificationResult, iat: number) => string; publicKey: string }; publicBase?: string; amdKds?: KdsFetcher; nrasApiKey?: () => string | undefined } = {}) {
    if (file && fs.existsSync(file)) { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); this.targets = j.targets ?? {}; this.lastRun = j.lastRun; this.ears = j.ears ?? {}; } catch { /* start fresh */ } }
  }
  private now() { return (this.opts.now ?? Date.now)(); }
  /** Replaced in one step: a stop in the middle of writing must not lose the week of history. */
  private save() { if (!this.file) return; const tmp = this.file + '.new'; fs.writeFileSync(tmp, JSON.stringify({ lastRun: this.lastRun, targets: this.targets, ears: this.ears }), { mode: 0o600 }); fs.renameSync(tmp, this.file); }

  /** Verifies one report body (any provider format) the way the browser does. */
  private checker?: ReturnType<typeof fullCheck>;
  private verify(body: Uint8Array, nonce: string, model: string): Promise<VerificationResult> {
    this.checker ??= fullCheck({ fetchImpl: this.opts.fetchImpl, engineBlocks: this.opts.engineBlocks, verifyTinfoil: this.opts.verifyTinfoil, amdKds: this.opts.amdKds, nrasApiKey: this.opts.nrasApiKey });
    return this.checker(body, nonce, model);
  }


  private record(t: Omit<StatusTarget, 'points' | 'changes' | 'seen'>, p: StatusPoint, facts: Partial<Record<ChangeField, string>> = {}, dl?: DeployLog) {
    const cur = this.targets[t.id] ?? { ...t, points: [] };
    Object.assign(cur, t);
    cur.points.push(p);
    const cutoff = this.now() - KEEP_MS;
    cur.points = cur.points.filter((x) => Date.parse(x.t) >= cutoff);
    // A change is a proven fact that differs from the last proven value (the first observation is the baseline).
    cur.seen ??= {};
    cur.recent ??= {};
    for (const [k, v] of Object.entries(facts) as [ChangeField, string][]) {
      const before = cur.seen[k];
      // Values accepted in the last day, newest last (the value r0 held until now counts as seen now).
      const rec = Object.fromEntries(Object.entries(cur.recent[k] ?? {}).filter(([, at]) => Date.parse(at) >= Date.parse(p.t) - RECENT_MS));
      if (before !== undefined) rec[before] ??= p.t;
      const accept = () => { cur.seen![k] = v; if (cur.pending) delete cur.pending[k]; delete rec[v]; rec[v] = p.t; cur.recent![k] = Object.fromEntries(Object.entries(rec).slice(-MAX_RECENT)); };
      if (before === undefined || before === v) { accept(); continue; }
      // SA-flap: Chutes serves a model from several enclave instances, each with its own measurement and firmware; the
      // public feed listed every switch between them as a change (about 20 entries a round). A value seen in the last
      // day is one r0 already reported; a new value, or one back after more than a day, is still a change.
      if (rec[v] !== undefined) { accept(); continue; }
      // Intel's verdict depends on which physical host answered; a model served from hosts at different TCB levels
      // would flip every round. Such a fact counts as changed only when two rounds in a row agree on the new value.
      if (CONFIRM_TWICE.includes(k) && cur.pending?.[k] !== v) { (cur.pending ??= {})[k] = v; continue; }
      (cur.changes ??= []).push({ t: p.t, what: k, from: before, to: v });
      accept();
    }
    if (facts.measurement) {
      const vs = cur.variants ??= {}, m = facts.measurement;
      vs[m] = { first: vs[m]?.first ?? p.t, last: p.t, ...Object.fromEntries(VARIANT_FIELDS.filter((k) => facts[k]).map((k) => [k, plainLine(facts[k]!, 160)])) };
    }
    if (cur.variants) cur.variants = Object.fromEntries(Object.entries(cur.variants).filter(([, x]) => Date.parse(x.last) >= cutoff).sort((a, b) => a[1].last.localeCompare(b[1].last)).slice(-MAX_VARIANTS));
    if (cur.changes) cur.changes = cur.changes.filter((c) => Date.parse(c.t) >= cutoff).slice(-MAX_CHANGES);
    if (dl) { const ev = trackLog(cur, dl, p.t, this.now() - MARK_KEEP_MS); if (ev) log({ event: 'status_deploy_log', reason: ev.kind }); }
    if (cur.logEvents) cur.logEvents = cur.logEvents.filter((c) => Date.parse(c.t) >= cutoff).slice(-MAX_LOG_EVENTS);
    this.targets[t.id] = cur;
  }

  async runOnce(): Promise<void> {
    const t = new Date(this.now()).toISOString();
    const jobs: { target: Omit<StatusTarget, 'points'>; fetch: (nonce: string) => Promise<{ status: number; body: Uint8Array } | undefined>; model: string }[] = [];
    for (const m of this.upstream.models()) jobs.push({ target: { id: m.id, name: m.name, provider: m.provider, kind: 'model' }, model: m.id, fetch: (n) => this.upstream.report(m.id, n, { batch: true }) });
    for (const p of this.upstream.providers?.() ?? []) {
      if (p.status !== 'attest-only') continue;
      jobs.push({ target: { id: 'provider:' + p.id, name: p.name, provider: p.id, kind: 'provider' }, model: 'router', fetch: (n) => this.upstream.providerReport!(p.id, n) });
    }
    for (const j of jobs) { // one after another: keeps load on providers and attestation services low
      const nonce = newNonce();
      try {
        const rep = await askAgain(() => j.fetch(nonce));
        if (retryAfterOf(rep)) continue; // the provider's fetch limit says nothing about the enclave: no point recorded
        if (!rep || rep.status !== 200) { delete this.ears[j.target.id]; this.record(j.target, { t, state: 'unreachable', why: `status ${rep?.status ?? 'none'}` }); continue; }
        const v = await this.verify(rep.body, nonce, j.model);
        if (this.opts.ear) { try { this.ears[j.target.id] = this.opts.ear.sign(v, Math.floor(this.now() / 1000)); } catch { delete this.ears[j.target.id]; } }
        // notes (degraded only): true = provider-side notes only, false = a real gap; missing = a point from before this rule
        const bad = v.checks.find((c) => c.status === 'fail') ?? v.checks.find((c) => c.status === 'warn' && c.id !== 'demo');
        this.record(j.target, { t, state: v.state, m: v.identity?.measurement?.slice(0, 16), ...(v.state === 'degraded' ? { notes: notesOnly(v.state, v.checks) } : {}), ...(bad && v.state !== 'verified' ? { why: (bad.label ?? bad.id).slice(0, 120) } : {}) }, identityFacts(v), v.state !== 'failed' ? v.identity?.deployLog : undefined);
      } catch (e: any) {
        delete this.ears[j.target.id];
        this.record(j.target, { t, state: 'unreachable', why: String(e?.message ?? e).slice(0, 120) });
      }
    }
    // SA-docsrun: a signed result only for targets checked now. A target dropped from the round (a provider that left
    // attest-only, a model no longer offered) kept its last token for days, so `r0 ear` failed on an expired result.
    const checked = new Set(jobs.map((j) => j.target.id));
    for (const id of Object.keys(this.ears)) if (!checked.has(id)) delete this.ears[id];
    // Targets no longer offered stay (with their history) until their last point is older than 7 days.
    for (const [id, x] of Object.entries(this.targets)) if (!x.points.length) delete this.targets[id];
    this.lastRun = t;
    this.save();
    log({ event: 'status_run', count: jobs.length });
  }

  /** Signed results that have not expired (a round skipped by a provider's fetch limit keeps the last one until then). */
  liveEars(): Record<string, string> {
    const nowS = Math.floor(this.now() / 1000), out: Record<string, string> = {};
    for (const [id, jwt] of Object.entries(this.ears)) { const exp = earExp(jwt); if (exp === undefined || nowS < exp) out[id] = jwt; }
    return out;
  }

  routes(): Record<string, Handler> {
    return {
      'GET /status': async () => json(200, {
        mode: this.upstream.mode, lastRun: this.lastRun, everyMinutes: 30,
        offered: this.upstream.models().map((m) => m.id),
        targets: ((ears) => Object.values(this.targets).map(({ logMarks, logUncompared, pending, recent: _recent, variants, ...x }) => {
          const vl = Object.entries(variants ?? {}).map(([m, v]) => ({ m: m.slice(0, 16), ...v })).sort((a, b) => b.last.localeCompare(a.last));
          // Review 151: count only instances r0 actually compared in the last 7 days.
          const recent = (r?: Record<string, { at: string }>) => Object.values(r ?? {}).filter((m) => Date.parse(m.at) >= this.now() - KEEP_MS).length;
          const n = recent(logMarks), u = recent(logUncompared);
          return { ...x, ...(vl.length ? { variants: vl } : {}), ...(n ? { instances: n } : {}), ...(u ? { uncompared: u } : {}), ...(ears[x.id] ? { ear: true } : {}) };
        }))(this.liveEars()),
      }, { 'cache-control': 'max-age=60' }),
      'GET /status/feed.xml': async () => ({ status: 200, headers: { 'content-type': 'application/atom+xml; charset=utf-8', 'cache-control': 'max-age=300' },
        body: new TextEncoder().encode(statusFeed(Object.values(this.targets), { base: this.opts.publicBase ?? 'https://app.r0.computer', updated: this.lastRun })) }),
      // Signed attestation results in the IETF RATS EAR format (JWT, EdDSA), one per target, from the latest round.
      'GET /status/ear': async (r) => {
        if (!this.opts.ear) return json(404, { error: 'not enabled' });
        const id = r.query.get('target');
        if (id !== null) {
          const jwt = this.liveEars()[id];
          return jwt ? { status: 200, headers: { 'content-type': 'application/jwt', 'cache-control': 'max-age=60' }, body: new TextEncoder().encode(jwt) } : json(404, { error: 'no result for this target' });
        }
        return json(200, { publicKey: this.opts.ear.publicKey, alg: 'EdDSA', profile: EAR_PROFILE, results: this.liveEars() }, { 'cache-control': 'max-age=60' });
      },
    };
  }
}

/** The exp claim of a compact JWT, or undefined when it has none or cannot be read. */
function earExp(jwt: string): number | undefined {
  try { const exp = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')).exp; return typeof exp === 'number' ? exp : undefined; } catch { return undefined; }
}
