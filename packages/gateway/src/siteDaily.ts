// SITE-fix: after SITE GO, r0.computer's home page is built again once a day by the job that already publishes
// batches-8453.json (publishList in server.ts), so its line "N receipt batches anchored on Base from ... to ..." stays
// true. The work is in ~/work/site/r0-new/daily.sh: build beside the live page, run the site checks, then rename; a
// failed check leaves the old page and writes a PROGRESS.md line. Off unless R0_SITE_DAILY=1 (the owner's SITE GO).
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SiteDailyDeps {
  env?: Record<string, string | undefined>;
  now?: () => Date;
  /** where the last start day is kept, so a restart does not build twice the same day */
  stateFile?: string;
  spawn?: (cmd: string, args: string[]) => void;
}

/** Returns the hook publishList calls after it wrote the lists; it starts daily.sh at most once per UTC day. */
export function siteDaily(proofDir: string, d: SiteDailyDeps = {}): () => boolean {
  const env = d.env ?? process.env;
  const on = env.R0_SITE_DAILY === '1';
  const script = env.R0_SITE_DAILY_SCRIPT ?? path.join(os.homedir(), 'work', 'site', 'r0-new', 'daily.sh');
  const live = env.R0_SITE_DAILY_LIVE ?? '/var/www/r0';
  const now = d.now ?? (() => new Date());
  const run = d.spawn ?? ((cmd, args) => { const c = nodeSpawn(cmd, args, { detached: true, stdio: 'ignore' }); c.on('error', () => {}); c.unref(); });
  let last = '';
  try { if (d.stateFile) last = fs.readFileSync(d.stateFile, 'utf8').trim(); } catch { /* first start */ }
  return () => {
    if (!on) return false;
    const day = now().toISOString().slice(0, 10);
    if (day === last) return false;
    last = day;
    try { if (d.stateFile) fs.writeFileSync(d.stateFile, day + '\n'); } catch { /* the day is still kept in memory */ }
    run('bash', [script, live, path.join(proofDir, 'batches-8453.json')]);
    return true;
  };
}
