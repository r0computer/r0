// Client side of r0's public key log (app and CLI). Given the signed head and all entries, checks that:
//  1. the head is signed by r0's published receipt key,
//  2. the entries hash to the signed root (so every entry shown is the one everyone else is shown for that root),
//  3. the log only grew since this client last accepted a head (its first entries still hash to the old root),
//  4. every key this client is about to use (and, if known, this app build) is in the log,
//  5. (U-keytag) the keys that keep users apart (relay key, blind signing keys) are the newest of their kind, so r0
//     cannot log a second key and hand it to one device to link that device's messages or spends.
// A failure of 1-4 for a key means r0 may be showing this person something it does not show everyone: sending stops.
import { logRoot, headMessage, type KeyLogEntry, type KeyLogHead, type KeyLogKind } from './tlog.ts';
import type { Check } from './types.ts';

/** `newest`: the key must be the newest logged entry of its kind (for relay keys: of its KEM); a key superseded more
 *  than `graceMs` ago gives `level` (U-keytag). Everyone is meant to get the same such key: a per-device key would let
 *  r0 link that device's messages or credits, and logging it would not be enough, since the old check only asked
 *  whether a key was in the log at all. */
export interface KeyLogUse { kind: KeyLogKind; value: string; label: string; required: boolean; newest?: { level: 'fail' | 'warn'; graceMs: number } }

/** Allowed clock difference between r0 and this device when judging entry times. */
export const KEYLOG_SKEW_MS = 10 * 60_000;
/** Relay keys come in one family per KEM (X-Wing and X25519 side by side); the KEM id is bytes 1-2 of the key config. */
const familyOf = (kind: KeyLogKind, value: string) => (kind === 'ohttp-key' ? value.slice(2, 6).toLowerCase() : '');

/** U-keytag: for each `newest` use, a sentence if a newer key of the same kind (and family) was logged more than the
 *  grace ago (or is dated in the future, which would stretch the grace). Clock-independent parts first: log order. */
export function staleKeys(entries: KeyLogEntry[], uses: KeyLogUse[], now: number): { use: KeyLogUse; detail: string }[] {
  const out: { use: KeyLogUse; detail: string }[] = [];
  for (const u of uses) {
    if (!u.newest) continue;
    const v = u.value.toLowerCase(), fam = familyOf(u.kind, v);
    let mine = -1;
    entries.forEach((e, i) => { if (e.kind === u.kind && e.value.toLowerCase() === v) mine = i; });
    if (mine < 0) continue; // reported as missing
    const newer = entries.slice(mine + 1).find((e) => e.kind === u.kind && e.value.toLowerCase() !== v && familyOf(e.kind, e.value.toLowerCase()) === fam);
    if (!newer) continue;
    const t = Date.parse(newer.at);
    if (!Number.isFinite(t) || t > now + KEYLOG_SKEW_MS) out.push({ use: u, detail: `r0 logged a newer ${u.label} dated ${newer.at}, which is in the future for this device` });
    else if (now - t > u.newest.graceMs + KEYLOG_SKEW_MS) out.push({ use: u, detail: `r0 gave this device an older ${u.label}; a newer one was logged at ${newer.at}. Reload the app; if this stays, r0 may be giving this device a key others do not get` });
  }
  return out;
}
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
  /** Milliseconds since the epoch on this device (tests). */
  now?: number;
}): Promise<KeyLogResult> {
  const by = p.by ?? 'your device';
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
  // SA-logfuzz: a remembered state that cannot be read (size not a whole number, root not 64 hex) used to skip the
  // rollback check without a word. It is still checked as a first visit (only this device writes it, and failing
  // forever would lock the user out), but the detail now says so.
  const prev = p.previous, prevOk = !prev || (typeof prev === 'object' && Number.isSafeInteger(prev.size) && prev.size >= 0 && typeof prev.root === 'string' && /^[0-9a-f]{64}$/.test(prev.root));
  if (prev && prevOk) {
    if (prev.size > h.size) return fail(`log shrank from ${prev.size} to ${h.size} entries since this device last checked`);
    if (prev.size > 0 && root(p.entries.slice(0, prev.size)) !== prev.root) return fail('log history was rewritten since this device last checked');
  }
  const missing = p.uses.filter((u) => !p.entries.some((e) => e.kind === u.kind && e.value.toLowerCase() === u.value.toLowerCase()));
  const hard = missing.filter((u) => u.required);
  if (hard.length) return fail(`not in the log: ${hard.map((u) => u.label).join(', ')}`);
  const stale = staleKeys(p.entries, p.uses.filter((u) => !missing.includes(u)), p.now ?? Date.now());
  const staleFail = stale.filter((x) => x.use.newest!.level === 'fail');
  if (staleFail.length) return fail(staleFail.map((x) => x.detail).join('; '));
  const listed = p.uses.filter((u) => !missing.includes(u)).map((u) => u.label);
  const detail = `log of ${h.size} entries, root ${h.root.slice(0, 16)}…${listed.length ? `; listed: ${listed.join(', ')}` : ''}${missing.length ? `; not listed yet: ${missing.map((u) => u.label).join(', ')}` : ''}${stale.length ? `; ${stale.map((x) => x.detail).join('; ')}` : ''}${prevOk ? '' : '; the log state this device remembered was unreadable, so growth since the last visit was not checked'}`;
  return { ok: true, accept: { size: h.size, root: h.root }, check: { id: 'keylog', label: KEYLOG_LABEL, status: missing.length || stale.length ? 'warn' : 'pass', detail, by } };
}
