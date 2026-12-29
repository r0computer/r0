// How fresh the enclave check behind the next message is, in plain words (item 58).
import { localTime } from './localTime.ts';
export const CHECK_MAX_AGE_MS = 10 * 60_000; // verify.ts reuses a passing check this long

const ago = (ms: number) => {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.floor(m / 60);
  return `${h} hour${h === 1 ? '' : 's'} ago`;
};
const clock = (ms: number) => localTime(ms, { hour: '2-digit', minute: '2-digit' });

/** Pure (tested). */
export function freshness(v: { verifiedAt: string; state: string }, strict: boolean, nowMs = Date.now(), maxAgeMs = CHECK_MAX_AGE_MS): string {
  const at = Date.parse(v.verifiedAt);
  if (!Number.isFinite(at)) return '';
  const age = Math.max(0, nowMs - at);
  const head = `This device checked the enclave ${ago(age)}.`;
  if (v.state === 'failed') return `${head} Nothing is sent after a failed check; the next message checks again first.`;
  if (strict) return `${head} Strict mode is on: every message is checked again first, with a new random number.`;
  if (age >= maxAgeMs) return `${head} That is more than ${Math.round(maxAgeMs / 60_000)} minutes ago, so the next message checks again first.`;
  return `${head} Messages sent until ${clock(at + maxAgeMs)} use this check; after that the next message checks again first.`;
}
