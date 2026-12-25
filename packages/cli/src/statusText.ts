// `r0 status` as plain lines. NIGHT-4c: change values were cut at 24 characters, so a GPU firmware change printed as
// "driver 595.58.03, VBIOS  -> driver 595.58.03, VBIOS " (the part that changed was cut off) and an engine change as two
// equal strings; a target with no check in the last day read "verified in 0 of 0 checks". Same wording as the status page.
import { changeLines, type StatusChange } from '../../app/src/lib/status.ts';

interface Point { t: string; state: string; why?: string }
interface Target { name: string; provider: string; kind: string; points: Point[]; changes?: { t: string; what: string; from: string; to: string }[] }

export function statusLines(s: { mode: string; lastRun?: string; targets: Target[] }, now = Date.now()): string[] {
  const out = [`mode ${s.mode}, last round ${s.lastRun ?? 'not yet'}`];
  const day = now - 24 * 3600_000;
  for (const t of s.targets) {
    const pts = t.points.filter((p) => Date.parse(p.t) >= day);
    const last = t.points.at(-1);
    const what = `${t.name} (${t.provider}${t.kind === 'provider' ? ', router attestation' : ''})`;
    if (!pts.length) out.push(`${'none'.padEnd(11)} ${what}: no check in the last 24 h${last ? `; last check ${last.t.slice(0, 16).replace('T', ' ')} UTC: ${last.state}${last.why ? ` (${last.why})` : ''}` : ''}`);
    else out.push(`${last!.state.padEnd(11)} ${what}: verified in ${pts.filter((p) => p.state === 'verified').length} of ${pts.length} checks in 24 h${last?.why ? `; last issue: ${last.why}` : ''}`);
    for (const c of changeLines(t.changes as StatusChange[] | undefined).slice(0, 10)) out.push(`            ${c.t.slice(0, 16).replace('T', ' ')} UTC: ${c.text}`);
  }
  return out;
}
