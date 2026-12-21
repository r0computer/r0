// Client side of r0's public key log (app and CLI). Given the signed head and all entries, checks that:
//  1. the head is signed by r0's published receipt key,
//  2. the entries hash to the signed root (so every entry shown is the one everyone else is shown for that root),
//  3. the log only grew since this client last accepted a head (its first entries still hash to the old root),
//  4. every key this client is about to use (and, if known, this app build) is in the log.
// A failure of 1-4 for a key means r0 may be showing this person something it does not show everyone: sending stops.
import { logRoot, headMessage, type KeyLogEntry, type KeyLogHead, type KeyLogKind } from './tlog.ts';
import type { Check } from './types.ts';

export interface KeyLogUse { kind: KeyLogKind; value: string; label: string; required: boolean }
export interface SeenHead { size: number; root: string }
export interface KeyLogResult { ok: boolean; check: Check; accept?: SeenHead }

export const KEYLOG_LABEL = "Keys r0 gave this device are in r0's public key log";

export async function checkKeyLog(p: {
  head: KeyLogHead;
  entries: KeyLogEntry[];
  expectSigner: string;
  uses: KeyLogUse[];
  previous?: SeenHead;
  verifySig: (message: string, signature: string, address: string) => Promise<boolean>;
  by?: string;
}): Promise<KeyLogResult> {
  const by = p.by ?? 'your browser';
  const fail = (detail: string): KeyLogResult => ({ ok: false, check: { id: 'keylog', label: KEYLOG_LABEL, status: 'fail', detail, by } });
  const h = p.head;
  // Review 96c: every field is type-checked here, so a malformed head or entry list fails the check instead of throwing.
  if (!h || typeof h !== 'object' || h.log !== 'r0-key-log' || !Number.isSafeInteger(h.size) || h.size < 0 || typeof h.root !== 'string' || !/^[0-9a-f]{64}$/.test(h.root)
    || typeof h.signer !== 'string' || typeof h.signature !== 'string' || typeof h.at !== 'string') return fail('malformed log head');
  if (!Array.isArray(p.entries) || !p.entries.every((e) => e && typeof e === 'object' && typeof e.kind === 'string' && typeof e.value === 'string' && typeof e.at === 'string' && (e.note === undefined || typeof e.note === 'string'))) return fail('malformed log entries');
  if (h.signer.toLowerCase() !== p.expectSigner.toLowerCase()) return fail('log head is not signed by r0\'s published key');
  let sigOk = false;
  try { sigOk = await p.verifySig(headMessage(h), h.signature, p.expectSigner); } catch { sigOk = false; }
  if (!sigOk) return fail('bad signature on the log head');
  if (p.entries.length !== h.size) return fail(`log has ${p.entries.length} entries, head says ${h.size}`);
  const root = (e: KeyLogEntry[]) => { try { return logRoot(e); } catch { return undefined; } };
  if (root(p.entries) !== h.root) return fail('entries do not match the signed root');
  if (p.previous) {
    if (p.previous.size > h.size) return fail(`log shrank from ${p.previous.size} to ${h.size} entries since this device last checked`);
    if (p.previous.size > 0 && root(p.entries.slice(0, p.previous.size)) !== p.previous.root) return fail('log history was rewritten since this device last checked');
  }
  const missing = p.uses.filter((u) => !p.entries.some((e) => e.kind === u.kind && e.value.toLowerCase() === u.value.toLowerCase()));
  const hard = missing.filter((u) => u.required);
  if (hard.length) return fail(`not in the log: ${hard.map((u) => u.label).join(', ')}`);
  const listed = p.uses.filter((u) => !missing.includes(u)).map((u) => u.label);
  const detail = `log of ${h.size} entries, root ${h.root.slice(0, 16)}…${listed.length ? `; listed: ${listed.join(', ')}` : ''}${missing.length ? `; not listed yet: ${missing.map((u) => u.label).join(', ')}` : ''}`;
  return { ok: true, accept: { size: h.size, root: h.root }, check: { id: 'keylog', label: KEYLOG_LABEL, status: missing.length ? 'warn' : 'pass', detail, by } };
}
