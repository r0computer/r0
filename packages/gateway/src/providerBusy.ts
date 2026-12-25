// NIGHT-1j: models whose provider keeps refusing messages ("overloaded", 429) or failing (5xx). Seen live on
// 2026-12-25: GLM 5.3 Flash at NEAR answered every message with 429 since 2026-12-23 07:01 UTC while it stayed listed
// as Verified, so a user who picked it got only "The service is temporarily overloaded. Please retry with exponential
// backoff." The gateway now remembers the last few outcomes per model (nothing about who sent them) and /config marks
// a model whose last BUSY_AFTER messages all failed at the provider, for BUSY_FOR after the latest failure. One answer
// clears it. Times are rounded down to the hour, so the public mark does not tell when someone wrote.
import fs from 'node:fs';

export const BUSY_AFTER = 3;
export const BUSY_FOR_MS = 6 * 3600_000;
const KEEP = 5, KEEP_MS = 48 * 3600_000, HOUR = 3600_000;

type Outcome = { at: number; ok: boolean };
export type Busy = { since: string; fails: number };

/** Did the provider fail this message? 429 and 5xx yes; other 4xx (a bad request, Chutes' moved instance 410) say
 *  nothing about the provider's health and are not counted. */
export function providerFailed(status: number): boolean | undefined {
  if (status < 400) return false;
  if (status === 429 || status >= 500) return true;
  return undefined;
}

export class BusyBoard {
  private seen = new Map<string, Outcome[]>();
  constructor(private file?: string, private now = () => Date.now()) {
    if (!file) return;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [m, l] of Object.entries(j ?? {})) if (Array.isArray(l)) this.seen.set(m, l.filter((o: any) => typeof o?.at === 'number' && typeof o?.ok === 'boolean').slice(-KEEP));
    } catch { /* none yet */ }
  }
  /** Notes the provider's answer status for one message to this model. */
  note(model: string, status: number): void {
    const f = providerFailed(status);
    if (f === undefined) return;
    const t = this.now(), l = (this.seen.get(model) ?? []).filter((o) => t - o.at < KEEP_MS);
    const was = this.busy(model);
    l.push({ at: t, ok: !f });
    this.seen.set(model, l.slice(-KEEP));
    // written on every change of the mark and on each failure (rare); answers that change nothing are not written
    if (this.file && (f || was)) { try { fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.seen))); } catch { /* the mark is best effort */ } }
  }
  busy(model: string): Busy | undefined {
    const t = this.now(), l = (this.seen.get(model) ?? []).filter((o) => t - o.at < KEEP_MS);
    if (l.length < BUSY_AFTER || l.slice(-BUSY_AFTER).some((o) => o.ok) || t - l[l.length - 1].at >= BUSY_FOR_MS) return undefined;
    let i = l.length; while (i > 0 && !l[i - 1].ok) i--;
    const first = l[i].at;
    return { since: new Date(Math.floor(first / HOUR) * HOUR).toISOString(), fails: l.length - i };
  }
  /** The model list with a `busy` mark on models whose provider keeps failing. */
  mark<M extends { id: string }>(models: M[]): (M & { busy?: Busy })[] {
    return models.map((m) => { const b = this.busy(m.id); return b ? { ...m, busy: b } : m; });
  }
}

/** What the app shows instead of the provider's own words when it refuses a message as overloaded. */
export function busyText(name: string): string {
  return `${name} is busy at its provider right now, so it did not answer. Your credits were not used. Try again in a few minutes, or pick another model.`;
}
