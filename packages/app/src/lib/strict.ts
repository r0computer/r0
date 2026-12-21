// Strict mode: verify the enclave again before every message (a new nonce, no reuse of the last check) and send only
// when the result is "verified": every check passed, none failed or warned (checks that do not apply, such as the
// operator note, may be skipped). Off by default; a device setting, not synced.
import { strictReason, type StrictInput } from '../../../attest/src/strict.ts';
const KEY = 'r0-strict';
export function strictMode(): boolean { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }
export function setStrictMode(on: boolean): void { try { on ? localStorage.setItem(KEY, '1') : localStorage.removeItem(KEY); } catch { /* storage blocked */ } }

/** Why strict mode refuses this verification, or undefined when it may be used (rule shared with the CLI). */
export function strictRefusal(v: StrictInput): string | undefined {
  const why = strictReason(v);
  return why === undefined ? undefined : `Strict mode: not every check passed (${why}), so nothing was sent. Open the badge for details, or turn strict mode off in Settings.`;
}
