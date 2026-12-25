// Content-free logger. Only whitelisted keys with short scalar values are written; anything else is dropped.
// Never pass request bodies, headers, prompts, answers, IPs or tokens here.
// Item 108: the same value rules as scripts/log-audit.mjs are applied before writing. A value that looks like an IP
// address, an e-mail address or a long id, key or token (also when percent-encoded) is dropped, and the line says only
// how many fields were dropped ("dropped"). So the promise holds even if a caller passes something it should not.
import { valueProblem } from './logRules.ts';

export const ALLOWED = new Set(['event', 'route', 'status', 'ms', 'model', 'provider', 'mode', 'credits', 'count', 'reason', 'bytes', 'batch', 'tx', 'chain', 'error', 'flushes', 'padded', 'rate', 'capped', 'slowed', 'dropped']);
let sink: (line: string) => void = (l) => process.stdout.write(l + '\n');
export function setLogSink(f: (line: string) => void) { sink = f; }

/** True when a string value may not be written under key `k` (the full value is checked, before any shortening). */
export const unsafeValue = (k: string, v: string) => valueProblem(k, v) !== undefined;

export function log(fields: Record<string, unknown>) {
  const out: Record<string, unknown> = { t: new Date().toISOString().slice(0, 16) }; // minute precision
  let dropped = 0;
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED.has(k) || k === 'dropped') continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') { if (unsafeValue(k, v)) dropped++; else out[k] = v.length > 80 ? v.slice(0, 80) : v; }
  }
  if (dropped) out.dropped = dropped;
  sink(JSON.stringify(out));
}
