// Comparing key log heads between people or devices. A head code is a signed head in one line of text:
//   r0head1:<size>:<root>:<signed at>:<signature>
// Two heads signed by r0 that cannot both be states of one append-only log are proof that r0 showed different people
// different logs (a split view). Comparing needs no witness: the smaller head must be a prefix of the larger one.
import { logRoot, headMessage, verifyConsistency, hexToBytes, type KeyLogEntry, type KeyLogHead } from './tlog.ts';

export interface HeadCode { size: number; root: string; at: string; signature: string }

export function encodeHead(h: Pick<KeyLogHead, 'size' | 'root' | 'at' | 'signature'>): string {
  return `r0head1:${h.size}:${h.root}:${h.at}:${h.signature}`;
}

const CODE_RE = /^r0head1:(\d{1,9}):([0-9a-f]{64}):(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z):(0x[0-9a-fA-F]{130})$/;
export function decodeHead(s: string): HeadCode | undefined {
  const m = CODE_RE.exec(s.trim());
  if (!m) return undefined;
  const size = Number(m[1]);
  return size >= 1 ? { size, root: m[2], at: m[3], signature: m[4] } : undefined;
}

export type CompareResult = { status: 'same' | 'older' | 'newer' | 'split' | 'invalid' | 'unproven'; detail: string };

/** Compares a pasted head with the log this device checked (its signed head and all entries). */
export async function compareHeads(p: {
  mine: { head: KeyLogHead; entries: KeyLogEntry[] };
  code: string;
  signer: string;
  verifySig: (message: string, signature: string, address: string) => Promise<boolean>;
  /** Consistency proof from r0 between two sizes (hex nodes); only needed when the other head is newer. */
  proof: (first: number, second: number) => Promise<string[]>;
}): Promise<CompareResult> {
  const o = decodeHead(p.code);
  if (!o) return { status: 'invalid', detail: 'this is not a key log head code (it starts with r0head1:)' };
  const sigOk = await p.verifySig(headMessage(o), o.signature, p.signer).catch(() => false);
  if (!sigOk) return { status: 'invalid', detail: 'this head is not signed by r0\'s receipt key, so it proves nothing either way' };
  const me = p.mine.head;
  if (o.size <= me.size) {
    const prefix = logRoot(p.mine.entries.slice(0, o.size));
    if (prefix !== o.root) return { status: 'split', detail: `r0 signed two different logs: at ${o.size} entries yours has root ${prefix.slice(0, 16)}…, theirs ${o.root.slice(0, 16)}…. Keep both head codes: together they prove it.` };
    return o.size === me.size
      ? { status: 'same', detail: `both have ${me.size} entries, root ${me.root.slice(0, 16)}…` }
      : { status: 'older', detail: `their head is an earlier state of your log (${o.size} of your ${me.size} entries)` };
  }
  let nodes: string[];
  try { nodes = await p.proof(me.size, o.size); } catch (e: any) { return { status: 'unproven', detail: `could not get a consistency proof from r0 (${String(e?.message ?? e).slice(0, 80)}); try again` }; }
  let ok = false;
  try { ok = Array.isArray(nodes) && nodes.every((x) => /^[0-9a-f]{64}$/.test(x)) && verifyConsistency(me.size, o.size, hexToBytes(me.root), hexToBytes(o.root), nodes.map(hexToBytes)); } catch { ok = false; }
  return ok
    ? { status: 'newer', detail: `their head is a later state of your log (${o.size} entries, yours ${me.size}); consistency proof checked` }
    : { status: 'unproven', detail: `r0 did not prove that their log (${o.size} entries) extends yours (${me.size}). If this repeats, keep both head codes: a log that only grows always has such a proof.` };
}
