// U-tz: daily limits (free credits, the Shielded trial, invite tickets) start again at 00:00 UTC, which most people
// cannot turn into their own clock in their head. These helpers add the local time and how long until then.

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** "01:00 your time, in 8 hours 29 minutes" (or "in 8 hours 29 minutes" when this device's clock is on UTC). Pure. */
export function untilUtcMidnight(now = new Date(), timeZone?: string): string {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const mins = Math.max(1, Math.ceil((next - now.getTime()) / 60_000));
  const h = Math.floor(mins / 60), m = mins % 60;
  const wait = `in ${h ? plural(h, 'hour') : ''}${h && m ? ' ' : ''}${m || !h ? plural(m, 'minute') : ''}`;
  const local = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(next);
  return local === '00:00' && offsetIsZero(next, timeZone) ? wait : `${local} your time, ${wait}`;
}

function offsetIsZero(at: number, timeZone?: string): boolean {
  const p = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(at);
  const g = (t: string) => Number(p.find((x) => x.type === t)?.value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour')) === at;
}

/** Adds one sentence with the local time to a text that names 00:00 UTC or midnight UTC; other texts stay as they are. */
export function withLocalReset(text: string, now = new Date(), timeZone?: string): string {
  if (!/\b(?:00:00|midnight) UTC\b/.test(text)) return text;
  return `${text} (00:00 UTC is ${untilUtcMidnight(now, timeZone)}.)`;
}
