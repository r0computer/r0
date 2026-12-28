// NIGHT-2ag: a payment signature (EIP-3009) is valid from the device's own clock until 5 minutes later. A phone whose
// clock is set by hand a few minutes slow signs a payment that arrives already expired; a fast one signs a window r0
// refuses as too long. The wallet asked, the user approved, and only then came 'payment invalid: expired'. The server's
// Date header of /config (read at app start, same origin, never through the relay) tells the device how far off it is,
// so the purchase is stopped before the wallet asks.

/** The gateway's 402 gives 300 s (maxTimeoutSeconds) and accepts 600 s more (AUTH_SLACK_SECONDS). A slow clock leaves
 *  the wallet 300 - skew seconds to sign: at least 100 s; a fast clock may use most of the 600 s. */
const SLOW_LIMIT_S = 200, FAST_LIMIT_S = 540;

import { clockRef } from './api.ts';
export { noteServerDate, forgetServerDate } from './api.ts';

/** Server time minus device time in seconds (positive: this device is slow), or undefined when unknown. Two estimates:
 *  the offset seen at load (wrong if the user has fixed the clock since) and the load time carried forward on the
 *  monotonic clock (wrong if a phone slept, since that clock may stop); the one nearer zero is used, so a purchase is
 *  stopped only when both say the clock is off. */
export function clockSkewSeconds(now = Date.now(), mono = performance.now()): number | undefined {
  const ref = clockRef; // live binding: set when /config loads
  if (!ref) return undefined;
  const atLoad = ref.server - ref.device, carried = ref.server + (mono - ref.mono) - now;
  return Math.round((Math.abs(atLoad) < Math.abs(carried) ? atLoad : carried) / 1000);
}

const minutes = (s: number) => { const m = Math.max(1, Math.round(Math.abs(s) / 60)); return `about ${m} minute${m === 1 ? '' : 's'}`; };

/** A sentence that stops a purchase before the wallet is asked, or undefined when the clock is good enough. */
export function payClockRefusal(skew = clockSkewSeconds()): string | undefined {
  if (skew === undefined) return undefined;
  const fix = 'Set the date and time on this device to automatic, reload r0, then buy again. Nothing was signed or paid.';
  if (skew > SLOW_LIMIT_S) return `The clock on this device is ${minutes(skew)} slow, so a payment signed now would arrive already expired. ${fix}`;
  if (skew < -FAST_LIMIT_S) return `The clock on this device is ${minutes(skew)} fast, so the payment service would refuse a payment signed now. ${fix}`;
  return undefined;
}
