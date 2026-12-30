// APP-rest point 5, one rule for one word: the model list, the chat, the status page and the status feed name a result
// with the same words. A machine whose only notes are about the provider's own setup (r0 checked it and tells you
// something) is "Verified, with notes"; a machine with a real gap (a check r0 could not complete) is "Partly verified"
// everywhere and never green. Used by the app (plainChecks.ts, status.ts) and by the gateway (statusWatch.ts, the feed).
import type { Check } from './types.ts';

type C = Pick<Check, 'id' | 'status' | 'detail'>;

/** Intel or AMD platform missing security updates: a fact about the provider's machine, not a gap in r0's check. */
export const TCB = /\bTCB\b|out ?of ?date|security update|advisor/i;

/** Warnings about the provider's own setup (r0 checked, and is telling you something), as opposed to a check r0 could
 *  not complete. Only these may show as "Verified, with notes". */
export function providerSide(c: C): boolean {
  if (c.status !== 'warn') return false;
  if (c.id === 'intel' || c.id === 'amd') return TCB.test(c.detail ?? '');
  return c.id === 'compose' || c.id === 'code' || c.id === 'containers' || c.id === 'workload' || c.id === 'weights';
}

/** True when a "degraded" result has only provider-side notes. The core of the promise (a fresh report, your messages
 *  encrypted to the enclave's key) must have passed, not been skipped: a provider r0 cannot send to yet never counts. */
export function notesOnly(state: string, checks: C[] | undefined): boolean {
  const cs = checks ?? [];
  const core = cs.filter((c) => c.id === 'fresh' || c.id === 'binding');
  return state === 'degraded' && !!cs.length && !cs.some((c) => c.status === 'fail')
    && !cs.some((c) => c.status === 'warn' && !providerSide(c)) && core.length > 0 && core.every((c) => c.status === 'pass');
}

export type ResultState = 'verified' | 'degraded' | 'failed' | 'demo' | 'unreachable';
export const WITH_NOTES = 'Verified, with notes';

/** The one word for a result. `notes` is notesOnly() of that result; unknown (an old record) means the weaker word. */
export function resultWord(state: ResultState | string, notes?: boolean): { word: string; cls: 'ok' | 'warn' | 'bad'; icon: 'check' | 'alert' | 'cross' } {
  if (state === 'verified') return { word: 'Verified', cls: 'ok', icon: 'check' };
  if (state === 'degraded') return notes === true ? { word: WITH_NOTES, cls: 'ok', icon: 'check' } : { word: 'Partly verified', cls: 'warn', icon: 'alert' };
  if (state === 'demo') return { word: 'Demo (simulated)', cls: 'warn', icon: 'alert' };
  if (state === 'failed') return { word: 'Failed', cls: 'bad', icon: 'cross' };
  return { word: 'Unreachable', cls: 'bad', icon: 'cross' };
}
