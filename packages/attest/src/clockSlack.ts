// SA-clock: hardware checks compare vendor certificates, revocation lists and NVIDIA tokens with this device's clock.
// A phone a few minutes slow used to see "NVIDIA token not yet valid", and a day slow "CRL is not yet valid" (a red
// Intel check, nothing sent). Accepting a vendor object that is dated a little in the future is safe: freshness comes
// from r0's random nonce, and a newer revocation list only knows more revocations. So a check that failed only because
// something is "not yet valid" is run once more with the clock moved forward by NOT_BEFORE_SLACK_S. Moving the clock
// forward can only make expiry checks stricter, so nothing expired is ever accepted this way.
// When a date check still fails, the detail names the device clock, so a wrong clock is not read as a bad enclave.

/** How far behind real time this device's clock may be for "not yet valid" dates (24 hours). */
export const NOT_BEFORE_SLACK_S = 24 * 3600;

/** Errors from a vendor date check (either direction). */
export const DATE_ERROR = /not yet valid|expired|outside its validity window|not valid at the verification time|validity invalid|nextUpdate/i;
/** Errors that only say "dated in the future" (the case the slack is for). */
export const NOT_YET_VALID = /not yet valid|outside its validity window|not valid at the verification time|validity invalid/i;

/** Runs a time-dependent check at nowSecs; if it failed with a not-yet-valid style error, once more at nowSecs + slack. */
export async function withClockSlack<T>(run: (nowSecs: number) => Promise<T>, errorOf: (r: T) => string | undefined, nowSecs: number): Promise<T> {
  const first = await run(nowSecs);
  const e = errorOf(first);
  if (!e || !NOT_YET_VALID.test(e)) return first;
  const second = await run(nowSecs + NOT_BEFORE_SLACK_S);
  return errorOf(second) ? first : second;
}

/** Same for checks that throw. */
export async function throwingWithClockSlack<T>(run: (nowSecs: number) => Promise<T>, nowSecs: number): Promise<T> {
  try { return await run(nowSecs); } catch (e: any) {
    if (!NOT_YET_VALID.test(String(e?.message ?? e))) throw e;
    try { return await run(nowSecs + NOT_BEFORE_SLACK_S); } catch { throw e; }
  }
}

const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/** The sentence added to a failed date check. */
export function clockNote(nowMs: number): string {
  return `These dates are compared with this device's clock, which reads ${utc(nowMs)}. If that is wrong, set the date and time to automatic and check again.`;
}

/** Adds the clock sentence to every failed or warned check whose detail is a vendor date error. Returns the same array.
 *  Only for checks run now on this device (not for recorded evidence checked at its capture time). */
export function noteClockOnDateErrors<C extends { status: string; detail?: string }>(checks: C[], nowMs = Date.now()): C[] {
  for (const c of checks) {
    if ((c.status === 'fail' || c.status === 'warn') && c.detail && DATE_ERROR.test(c.detail) && !c.detail.includes("this device's clock")) {
      c.detail = `${c.detail}. ${clockNote(nowMs)}`;
    }
  }
  return checks;
}
