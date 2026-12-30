// Status page data: 30-minute buckets for the last 24 hours and plain-language summaries.
/** `notes`: a degraded result whose only notes are provider-side (APP-rest point 5); missing on old points, which then
 *  get the weaker word. */
export interface StatusPoint { t: string; state: 'verified' | 'degraded' | 'failed' | 'demo' | 'unreachable'; m?: string; why?: string; notes?: boolean }
import { resultWord } from '../../../attest/src/oneWord.ts';
import { CHANGE_LABEL, type ChangeField } from '../../../attest/src/facts.ts';
import { localTime } from './localTime.ts';
export { CHANGE_LABEL, type ChangeField };
export interface StatusChange { t: string; what: ChangeField; from: string; to: string }
/** Item 150: a deploy-log event of one enclave instance (from r0's watch). */
export interface LogEvent { t: string; instance: string; kind: 'grew' | 'restarted'; count: number; addedCount?: number; added?: string[]; before?: number; since: string; repeats?: number; last?: string }
export interface StatusTarget { id: string; name: string; provider: string; kind: 'model' | 'provider'; points: StatusPoint[]; changes?: StatusChange[]; logEvents?: LogEvent[]; /** enclave instances whose deploy log r0 compared in the last 7 days */ instances?: number; /** instances whose log was too long to compare */ uncompared?: number; /** a signed EAR result from the latest round is available */ ear?: boolean; /** the latest facts r0's watch saw */ seen?: Partial<Record<ChangeField, string>>; /** U-variants: each enclave measurement accepted in the last 7 days, newest first */ variants?: Variant[] }
export interface Variant { m: string; first: string; last: string; gpu?: string; tdx?: string; snp?: string }

const shortVal = (v: string) => (v.length > 40 ? `${v.slice(0, 18)}…${v.slice(-8)}` : v);
/** One plain line per change, newest first. */
export function changeLines(changes: StatusChange[] | undefined): { t: string; text: string; what: ChangeField }[] {
  return [...(changes ?? [])].reverse().map((c) => ({ t: c.t, what: c.what, text: `${CHANGE_LABEL[c.what] ?? c.what} changed from ${shortVal(c.from)} to ${shortVal(c.to)}` }));
}
/** Deploy-log events as plain lines, newest first; `detail` lists the new entries. */
export function logLines(ev: LogEvent[] | undefined): { t: string; text: string; detail: string[] }[] {
  return [...(ev ?? [])].reverse().map((e) => {
    const i = e.instance.lastIndexOf(':'), inst = (i >= 0 ? e.instance.slice(i + 1) : e.instance).slice(0, 12) || e.instance.slice(0, 12);
    if (e.kind === 'restarted') return { t: e.t, text: `Deploy log of instance ${inst} does not continue the one seen before (${e.before} entries then, ${e.count} now)${e.repeats ? `; seen ${e.repeats} times within a day` : ''}`, detail: [] };
    const n = e.addedCount ?? 0, shown = e.added ?? [];
    return { t: e.t, text: `${n === 1 ? '1 new deploy entry' : `${n} new deploy entries`} on instance ${inst}${n > shown.length ? ` (last ${shown.length} shown)` : ''}`, detail: shown };
  });
}
export interface StatusData { mode: 'demo' | 'live'; lastRun?: string; everyMinutes: number; offered: string[]; targets: StatusTarget[] }

const RANK: Record<StatusPoint['state'], number> = { verified: 0, demo: 1, degraded: 1, failed: 2, unreachable: 2 };
const rank = (p: StatusPoint) => (p.state === 'degraded' && p.notes ? 0.5 : RANK[p.state]);
/** The one word for a result, the same as the model list and the chat use (attest/src/oneWord.ts). */
export function stateWord(s: StatusPoint['state'], notes?: boolean): { word: string; cls: 'ok' | 'warn' | 'bad'; icon: 'check' | 'alert' | 'cross' } {
  return resultWord(s, notes);
}
/** The word of one recorded point. */
export const pointWord = (p: StatusPoint) => stateWord(p.state, p.notes);

/** DOM id of a target's card on the status page (ids hold slashes and dots). */
export const cardId = (id: string) => `st-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

/** "At a glance": targets grouped by their latest result, best first, so a phone user sees every model without
 *  scrolling through all cards. Each group keeps the page's order. */
export function overview(targets: StatusTarget[]): { word: string; cls: 'ok' | 'warn' | 'bad' | 'none'; icon: 'check' | 'alert' | 'cross' | 'dash'; items: { id: string; name: string }[] }[] {
  const order = ['Verified', 'Verified, with notes', 'Partly verified', 'Demo (simulated)', 'Failed', 'Unreachable', 'No data'];
  const word = (t: StatusTarget) => { const p = t.points.at(-1); return p ? pointWord(p).word : 'No data'; };
  return order.map((w) => {
    const items = targets.filter((t) => word(t) === w).map((t) => ({ id: t.id, name: t.name }));
    const first = targets.find((t) => word(t) === w)?.points.at(-1);
    const st = first ? pointWord(first) : { word: 'No data', cls: 'none' as const, icon: 'dash' as const };
    return { ...st, items };
  }).filter((g) => g.items.length);
}

export function buckets(points: StatusPoint[], now: number, n = 48, size = 30 * 60_000): { cls: string; title: string }[] {
  const out: { worst?: StatusPoint; count: number }[] = Array.from({ length: n }, () => ({ count: 0 }));
  const start = now - n * size;
  for (const p of points) {
    const t = Date.parse(p.t);
    if (t < start || t > now) continue;
    const i = Math.min(n - 1, Math.floor((t - start) / size));
    const b = out[i];
    b.count++;
    if (!b.worst || rank(p) > rank(b.worst)) b.worst = p;
  }
  return out.map((b, i) => {
    const from = new Date(start + i * size), to = new Date(start + (i + 1) * size);
    const span = `${localTime(from, { hour: '2-digit', minute: '2-digit' })}–${localTime(to, { hour: '2-digit', minute: '2-digit' })}`;
    if (!b.worst) return { cls: 'none', title: `${span}: no check` };
    const w = pointWord(b.worst);
    return { cls: w.cls, title: `${span}: ${w.word}${b.worst.why ? ` (${b.worst.why})` : ''}` };
  });
}

/** "Verified in 47 of 48 checks in the last 24 hours" and the same for 7 days. */
export function summary(points: StatusPoint[], now: number): { text24: string; text7: string; ok24: number; n24: number } {
  const count = (ms: number) => {
    const p = points.filter((x) => now - Date.parse(x.t) <= ms);
    return { ok: p.filter((x) => x.state === 'verified' || (x.state === 'degraded' && x.notes)).length, notes: p.filter((x) => x.state === 'degraded' && x.notes).length, demo: p.filter((x) => x.state === 'demo').length, n: p.length };
  };
  const d = count(24 * 3600_000), w = count(7 * 24 * 3600_000);
  // "Verified" counts the results with provider-side notes too, and says how many had them (APP-rest point 5)
  const say = (c: { ok: number; notes: number; demo: number; n: number }, span: string) =>
    !c.n ? `No checks in the last ${span}` : c.demo === c.n ? `Demo (simulated) in all ${c.n} check${c.n === 1 ? '' : 's'} in the last ${span}` : `Verified in ${c.ok} of ${c.n} check${c.n === 1 ? '' : 's'}${c.notes ? ` (${c.notes} with notes)` : ''} in the last ${span}`;
  return { text24: say(d, '24 hours'), text7: say(w, '7 days').replace(/ in the last 7 days$/, '').replace(/^No checks$/, 'no checks'), ok24: d.ok, n24: d.n };
}
