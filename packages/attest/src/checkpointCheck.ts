// Item 67: r0's key log as a standard checkpoint (C2SP tlog-checkpoint, signed with the logged checkpoint key).
// Checks the note against the entries the client already verified, so standard tooling and witnesses that read the
// checkpoint see the same tree as the app.
import { parseVkey, parseNote, verifyNoteSig, parseCheckpoint } from './note.ts';
import { rootOf, entryLeaf, verifyConsistency, type KeyLogEntry } from './tlog.ts';
import type { Check } from './types.ts';

export const CHECKPOINT_LABEL = "r0's standard checkpoint matches its key log";

/** `proof`: for a checkpoint newer than the entries, r0's consistency proof from the entries' size to the checkpoint's. */
export function checkpointCheck(p: { note: string; vkey: string; entries: KeyLogEntry[]; by: string; proof?: Uint8Array[] }): Check & { size?: number } {
  const res = (status: Check['status'], detail: string, size?: number) => ({ id: 'checkpoint', label: CHECKPOINT_LABEL, status, detail, by: p.by, ...(size !== undefined ? { size } : {}) });
  const v = parseVkey(p.vkey);
  if (!v) return res('fail', 'the published checkpoint key is malformed');
  if (!p.entries.some((e) => e.kind === 'checkpoint-key' && e.value === p.vkey)) return res('fail', 'the checkpoint key is not in the key log');
  const n = parseNote(p.note);
  if (!n) return res('fail', 'the checkpoint is not a valid signed note');
  const sig = verifyNoteSig(n, v);
  if (sig !== 'ok') return res('fail', sig === 'bad' ? 'bad signature on the checkpoint' : 'the checkpoint is not signed by the checkpoint key');
  const c = parseCheckpoint(n.text);
  if (!c) return res('fail', 'malformed checkpoint');
  if (c.origin !== v.name) return res('fail', `checkpoint origin ${c.origin} is not the key's name ${v.name}`);
  // Read after the entries, so it must be the same tree or a newer one; a newer one must extend the verified log
  // (review 69a: a "newer" checkpoint used to be only a warning, which a hostile server could always choose).
  if (c.size < p.entries.length) return res('fail', `the checkpoint (${c.size} entries) is older than the log checked (${p.entries.length})`, c.size);
  if (c.size > p.entries.length) {
    const ok = !!p.proof && p.entries.length > 0 && verifyConsistency(p.entries.length, c.size, rootOf(p.entries.map(entryLeaf)), c.root, p.proof);
    return ok ? res('pass', `${c.origin}, ${c.size} entries (newer than the ${p.entries.length} checked, proven to extend them), signed by the logged checkpoint key`, c.size)
      : res('fail', `the checkpoint (${c.size} entries) does not provably extend the log checked (${p.entries.length})`, c.size);
  }
  const root = rootOf(p.entries.slice(0, c.size).map(entryLeaf));
  if (!root.every((x, i) => x === c.root[i])) return res('fail', `the checkpoint's root for ${c.size} entries differs from the verified log`, c.size);
  return res('pass', `${c.origin}, ${c.size} entries, signed by the logged checkpoint key`, c.size);
}
