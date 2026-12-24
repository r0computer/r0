// SA-logkeep: the gateway keeps its own log short. The privacy policy says gateway log lines are kept 14 days or
// less, but pm2 only appends (no rotation module runs, and no other process may run). So the gateway trims the two
// files pm2 writes for it (pm2 hands their paths over as pm_out_log_path / pm_err_log_path): lines older than
// KEEP_DAYS go, checked at start and every 6 hours, so nothing is older than 13 days + 6 hours. Lines without a
// time (start-up notices on stderr) are kept only as the last MAX_PLAIN lines of the file.
import fs from 'node:fs';

export const KEEP_DAYS = 13;
export const MAX_PLAIN = 500;
const DAY = 86_400_000;

/** Time of a log line ({"t":"YYYY-MM-DDTHH:MM",...}) in ms, or undefined for a line without one. */
export function lineTime(line: string): number | undefined {
  const m = /^\{"t":"(\d{4}-\d\d-\d\dT\d\d:\d\d)"/.exec(line);
  if (!m) return undefined;
  const t = Date.parse(m[1] + 'Z');
  return Number.isFinite(t) ? t : undefined;
}

/** The text with old lines removed; the same string when nothing goes. */
export function trimText(text: string, now: number, keepDays = KEEP_DAYS, maxPlain = MAX_PLAIN): string {
  const cut = now - keepDays * DAY;
  const lines = text.split('\n');
  const tail = lines.pop() ?? ''; // '' after a final newline; a half-written last line is kept as it is
  // the first line still inside the window: everything before it is old (timed lines are in time order)
  let first = lines.findIndex((l) => { const t = lineTime(l); return t !== undefined && t >= cut; });
  const timed = lines.some((l) => lineTime(l) !== undefined);
  if (first < 0) first = timed ? lines.length : 0;
  let kept = lines.slice(first);
  // plain lines (no time) inside the kept part: only the last maxPlain of them
  let plain = kept.filter((l) => lineTime(l) === undefined).length;
  if (plain > maxPlain) kept = kept.filter((l) => lineTime(l) !== undefined || plain-- <= maxPlain);
  if (kept.length === lines.length) return text;
  return kept.map((l) => l + '\n').join('') + tail;
}

/** Trims one log file in place. Returns how many bytes were removed (0 when the file is missing or already short). */
export function trimLogFile(file: string, now = Date.now()): number {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return 0; }
  const next = trimText(text, now);
  if (next === text) return 0;
  // pm2 holds the file open for appending, so its next line lands at the new end.
  fs.writeFileSync(file, next);
  return Buffer.byteLength(text) - Buffer.byteLength(next);
}

/** The files pm2 writes for this process (none when not run by pm2, or when pm2 discards a stream). */
export function pm2LogFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  return [env.pm_out_log_path, env.pm_err_log_path].filter((f): f is string => !!f && f !== '/dev/null' && f !== 'NULL');
}

export function startLogTrim(files = pm2LogFiles(), everyMs = 6 * 3600_000, onTrim?: (bytes: number) => void): void {
  if (!files.length) return;
  const run = () => { let n = 0; for (const f of new Set(files)) { try { n += trimLogFile(f); } catch { /* next time */ } } if (n) onTrim?.(n); };
  run();
  setInterval(run, everyMs).unref();
}
