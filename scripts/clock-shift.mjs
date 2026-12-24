// SA-timebomb: runs code with the clock moved forward, to find tests and checks that break on a calendar date.
//   R0_CLOCK_SHIFT_DAYS=30 NODE_OPTIONS="--import ./scripts/clock-shift.mjs" npx vitest run
// Only Date moves; file times do not, so tests that judge a lock file stale by its mtime fail under a shift
// (testnetDeploy "held lock", cli creditsShared): those two are known and not date bugs.
const OFF = Number(process.env.R0_CLOCK_SHIFT_DAYS || 0) * 86400000;
const R = Date;
class D extends R { constructor(...a) { if (a.length === 0) super(R.now() + OFF); else super(...a); } static now() { return R.now() + OFF; } }
globalThis.Date = D;
