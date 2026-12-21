// Item 144 (review 146): "deploy log changes since your last chat". The provider's deploy manager keeps a log of what
// it started (compose file and its hash, commit, services) and signs it in its own quote with r0's nonce, from the
// same TD as the model (near.ts check "code"). What it starts after boot is not in the boot measurement (item 142).
// The device remembers, per enclave instance (app id + instance id from the replayed boot events), how long the log
// was and a hash chain over the attested entries themselves; the next check shows the entries added since, or says
// the log does not continue the one seen. Containers that other helpers swap (the launcher, a collector) are not in
// this log.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concat, enc } from './bytes.ts';

export interface DeployAction { at: string; action: string; commit: string; file: string; fileSha256: string; services: string[] }
export interface DeployLog {
  instance: string;
  /** Number of entries in the attested log. */
  count: number;
  /** chain[i] = sha256(chain[i-1] || sha256(canonical JSON of entry i)), over the raw attested entries; empty when the
   *  log is longer than MAX_CHAIN (then it is not compared). */
  chain: string[];
  /** Summaries of the last TAIL entries (for display); tail[0] is entry number count - tail.length. */
  tail: DeployAction[];
}
export interface LogMark { count: number; hash: string; at: string }

export const MAX_CHAIN = 20_000;
export const TAIL = 200;
const str = (v: unknown, n = 200) => (typeof v === 'string' ? v.slice(0, n) : '');
const canon = (v: any): any => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;

export function summarize(a: any): DeployAction {
  return {
    at: str(a?.timestamp, 40), action: str(a?.action, 40), commit: str(a?.commit ?? a?.tag, 64), file: str(a?.file), fileSha256: str(a?.file_sha256, 64),
    services: Array.isArray(a?.services) ? a.services.filter((s: unknown) => typeof s === 'string').slice(0, 50).map((s: string) => s.slice(0, 100)) : [],
  };
}

/** The device's view of an attested log: length, hash chain over the raw entries, and the last entries summarised. */
export function deployLogOf(instance: string, raw: unknown[]): DeployLog {
  const chain: string[] = [];
  if (raw.length <= MAX_CHAIN) {
    let prev = new Uint8Array(32);
    for (const e of raw) { prev = sha256(concat(prev, sha256(enc.encode(JSON.stringify(canon(e)))))); chain.push(bytesToHex(prev)); }
  }
  return { instance, count: raw.length, chain, tail: raw.slice(-TAIL).map(summarize) };
}

const headOf = (log: DeployLog, n: number) => (n === 0 ? '0'.repeat(64) : log.chain[n - 1]);
export const markOf = (log: DeployLog, at: string): LogMark | undefined => (log.chain.length === log.count ? { count: log.count, hash: headOf(log, log.count), at } : undefined);

export type LogDiff =
  | { kind: 'same'; since: string; count: number }
  | { kind: 'grew'; since: string; added: DeployAction[]; addedCount: number; count: number }
  | { kind: 'restarted'; since: string; before: number; count: number }
  | { kind: 'other-instance'; since: string; count: number }
  | { kind: 'too-long'; count: number };

/** Today's log against what this device saw for this instance (`mark`), or for other instances of the model. */
export function diffLog(mark: LogMark | undefined, log: DeployLog, seenOther?: string): LogDiff | undefined {
  if (log.chain.length !== log.count) return mark || seenOther ? { kind: 'too-long', count: log.count } : undefined;
  if (!mark) return seenOther ? { kind: 'other-instance', since: seenOther, count: log.count } : undefined;
  const n = log.count;
  if (n >= mark.count && headOf(log, mark.count) === mark.hash) {
    if (n === mark.count) return { kind: 'same', since: mark.at, count: n };
    const addedCount = n - mark.count;
    return { kind: 'grew', since: mark.at, added: log.tail.slice(-Math.min(addedCount, log.tail.length)), addedCount, count: n };
  }
  return { kind: 'restarted', since: mark.at, before: mark.count, count: n };
}

/** One line per action: "2026-12-18 22:12 UTC compose_up prod/x.yaml (file b36684bd06) at dd62d73d60 (svc-a, svc-b)". */
export function actionLine(a: DeployAction): string {
  const t = /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(a.at) ? `${a.at.slice(0, 10)} ${a.at.slice(11, 16)} UTC ` : '';
  const svc = a.services.length ? ` (${a.services.slice(0, 4).join(', ')}${a.services.length > 4 ? ` +${a.services.length - 4}` : ''})` : '';
  return `${t}${a.action || 'action'} ${a.file || '?'}${a.fileSha256 ? ` (file ${a.fileSha256.slice(0, 10)})` : ''}${a.commit ? ` at ${a.commit.slice(0, 10)}` : ''}${svc}`;
}

