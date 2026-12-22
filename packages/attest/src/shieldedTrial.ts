// S1-trial: the origin of Shielded trial tokens (a fourth blind key). Kept out of credits.ts so the SDK's files do not
// change: the SDK has no trial.
export const SHIELDED_TRIAL_ORIGIN = ['shielded-trial.r0.computer'];
/** Messages per person (IP, counted only when the tokens are handed out) per UTC day. */
export const TRIAL_PER_DAY = 5;
/** Longest answer of a trial message, in tokens. */
export const TRIAL_MAX_OUTPUT = 800;
/** Only models whose normal price is at most this many credits per message are in the trial (cheap and mid-priced). */
export const TRIAL_MAX_CREDITS = 16;
/** A trial message is one token, so its request must fit the first 64 KiB. */
export const TRIAL_MAX_BODY = 64 * 1024;
