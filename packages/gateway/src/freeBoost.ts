// FREE-day (owner, 2026-12-26): more free credits for set UTC days, from the environment, ending by itself.
//   R0_FREE_BOOST_UNTIL=2026-12-28T00:00:00Z  (ISO time, UTC; required, at most 7 days ahead of the start)
//   R0_FREE_BOOST_GRANTS=5                     (grants of R0_FREE_CREDITS per network address per UTC day, 1-10)
//   R0_FREE_BOOST_TOTAL=50000                  (free credits for everyone together per UTC day, up to 100,000)
// Anything missing or out of range: no boost (the usual limits), with one line in the log saying why.
export interface FreeBoost { until: number; grants: number; total: number }
const MAX_DAYS = 7, MAX_GRANTS = 10, MAX_TOTAL = 100_000;

export function parseFreeBoost(env: Record<string, string | undefined>, now = Date.now()): { boost?: FreeBoost; why?: string } {
  const u = env.R0_FREE_BOOST_UNTIL;
  if (!u) return {};
  const until = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(u) ? Date.parse(u) : NaN;
  const grants = Number(env.R0_FREE_BOOST_GRANTS), total = Number(env.R0_FREE_BOOST_TOTAL);
  if (!Number.isFinite(until)) return { why: 'R0_FREE_BOOST_UNTIL is not a UTC time like 2026-12-28T00:00:00Z' };
  if (until <= now) return { why: `the free boost ended at ${u}` };
  if (until - now > MAX_DAYS * 86_400_000) return { why: `R0_FREE_BOOST_UNTIL is more than ${MAX_DAYS} days ahead` };
  if (!Number.isInteger(grants) || grants < 1 || grants > MAX_GRANTS) return { why: `R0_FREE_BOOST_GRANTS must be 1 to ${MAX_GRANTS}` };
  if (!Number.isInteger(total) || total < 1 || total > MAX_TOTAL) return { why: `R0_FREE_BOOST_TOTAL must be 1 to ${MAX_TOTAL}` };
  return { boost: { until, grants, total } };
}

/** For server.ts: { freeBoost } when the environment sets a valid boost, else nothing. Logs one content-free line
 *  (event free_boost: mode on with grants as count and the daily total as credits, or mode off with the reason). */
export function freeBoostFromEnv(env: Record<string, string | undefined>, log: (f: Record<string, unknown>) => void): { freeBoost?: FreeBoost } {
  const { boost, why } = parseFreeBoost(env);
  if (why) log({ event: 'free_boost', mode: 'off', reason: why });
  if (boost) log({ event: 'free_boost', mode: 'on', count: boost.grants, credits: boost.total, reason: `ends ${new Date(boost.until).toISOString().slice(0, 10)}` });
  return boost ? { freeBoost: boost } : {};
}
