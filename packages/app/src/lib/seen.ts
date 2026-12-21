// "Changed since your last chat": this device remembers, per model, the measured software it ran when you last sent
// it a message (enclave measurement, container configuration, deployed code, inference engine, GPU firmware, TDX
// module). The verification sheet compares today's check with it. Kept in the encrypted vault (which models you use
// is private), never synced, nothing kept for incognito chats.
import * as vault from './vault.ts';
import { identityFacts, factChanges, SOFTWARE_FIELDS, type Facts, type ChangeField } from '../../../attest/src/facts.ts';

/** The enclave's software facts only (Intel's verdict is tracked by the status page, not per device). */
const softwareFacts = (v: VerificationResult): Facts => Object.fromEntries(Object.entries(identityFacts(v)).filter(([k]) => SOFTWARE_FIELDS.includes(k as ChangeField)));
import type { VerificationResult } from '../../../attest/src/types.ts';
import { diffLog, markOf, type LogDiff, type LogMark, type DeployLog } from '../../../attest/src/deployLog.ts';

const KEY = 'seen-software';
const KEEP_CHANGE_MS = 7 * 24 * 3600_000;
export type Change = { what: ChangeField; from: string; to: string };
export interface LogChange { at: string; diff: LogDiff }
interface Seen { at: string; facts: Facts; lastChange?: { at: string; since: string; changes: Change[] }; logs?: Record<string, LogMark>; lastLogChange?: LogChange }
const MAX_INSTANCES = 8;
type Book = Record<string, Seen>;

/** Pure (tested): the record after sending to `model` with verification facts `now` at time `at`. */
export function noteSend(prev: Seen | undefined, now: Facts, at: string, log?: DeployLog): Seen | undefined {
  if (!Object.keys(now).length) return prev; // demo or failed: nothing measured
  // Item 144: the deploy log length and hash per enclave instance (the most recent few instances). Review 146: a change
  // met when sending is kept for a week, so sending without opening the sheet does not hide it.
  let logs = prev?.logs, logChange: LogChange | undefined;
  if (log) {
    const d = logDiffFor(prev?.logs, log);
    if (d && d.kind !== 'same') logChange = { at, diff: d.kind === 'grew' ? { ...d, added: d.added.slice(-20) } : d };
    const m = markOf(log, at);
    const rest = Object.entries(prev?.logs ?? {}).filter(([k]) => k !== log.instance);
    logs = Object.fromEntries([...(m ? [[log.instance, m] as const] : []), ...rest].sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, MAX_INSTANCES));
  }
  const keepLog = logChange ?? (prev?.lastLogChange && Date.parse(at) - Date.parse(prev.lastLogChange.at) < KEEP_CHANGE_MS ? prev.lastLogChange : undefined);
  const changes = prev ? factChanges(prev.facts, now) : [];
  const keep = prev?.lastChange && Date.parse(at) - Date.parse(prev.lastChange.at) < KEEP_CHANGE_MS ? prev.lastChange : undefined;
  // Facts not measured this time (for example no GPU check) are carried over, so a later check still compares.
  return { at, facts: { ...(prev?.facts ?? {}), ...now }, ...(logs ? { logs } : {}), ...(keepLog ? { lastLogChange: keepLog } : {}), ...(changes.length ? { lastChange: { at, since: prev!.at, changes } } : keep ? { lastChange: keep } : {}) };
}

export interface SinceLast { lastAt: string; changes: Change[]; compared: ChangeField[]; lastChange?: Seen['lastChange']; log?: LogDiff; lastLogChange?: LogChange }

/** This instance's log against the device's mark for it; when only other instances of the model were seen, says so. */
function logDiffFor(marks: Record<string, LogMark> | undefined, log: DeployLog): LogDiff | undefined {
  const other = Object.entries(marks ?? {}).filter(([k]) => k !== log.instance).map(([, m]) => m.at).sort().at(-1);
  return diffLog(marks?.[log.instance], log, other);
}

/** Pure (tested): today's verification against the record. undefined when this model was never used here. */
export function compareSeen(rec: Seen | undefined, v: VerificationResult, nowMs = Date.now()): SinceLast | undefined {
  if (!rec) return undefined;
  const lastChange = rec.lastChange && nowMs - Date.parse(rec.lastChange.at) < KEEP_CHANGE_MS ? rec.lastChange : undefined;
  const now = softwareFacts(v);
  const compared = (Object.keys(now) as ChangeField[]).filter((k) => rec.facts[k] !== undefined);
  const dl = v.identity?.deployLog;
  const log = dl ? logDiffFor(rec.logs, dl) : undefined;
  const lastLogChange = rec.lastLogChange && nowMs - Date.parse(rec.lastLogChange.at) < KEEP_CHANGE_MS ? rec.lastLogChange : undefined;
  return { lastAt: rec.at, changes: factChanges(rec.facts, now), compared, lastChange, ...(log ? { log } : {}), ...(lastLogChange ? { lastLogChange } : {}) };
}

export async function recordSend(model: string, v: VerificationResult, incognito: boolean): Promise<void> {
  if (incognito || !vault.isUnlocked()) return;
  const facts = softwareFacts(v), at = new Date().toISOString();
  // One update at a time: two quick sends (or two tabs) must not drop each other's record.
  await vault.update<Book>(KEY, (book = {}) => {
    const next = noteSend(book[model], facts, at, v.state === 'failed' ? undefined : v.identity?.deployLog);
    return !next || next === book[model] ? undefined : { ...book, [model]: next };
  });
}

export async function sinceLast(model: string, v: VerificationResult): Promise<SinceLast | undefined> {
  if (!vault.isUnlocked()) return undefined;
  return compareSeen((await vault.get<Book>(KEY))?.[model], v);
}
