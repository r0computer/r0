// SITE-fix: r0.computer's daily rebuild starts from the batch-list job at most once per UTC day, and only when switched on.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { siteDaily } from '../src/siteDaily.ts';

describe('siteDaily', () => {
  it('does nothing while R0_SITE_DAILY is not 1 (before SITE GO)', () => {
    const runs: string[][] = [];
    const hook = siteDaily('/var/www/r0-proof', { env: {}, spawn: (c, a) => runs.push([c, ...a]) });
    expect(hook()).toBe(false); expect(hook()).toBe(false);
    expect(runs).toEqual([]);
  });
  it('switched on: once a UTC day, with the live folder and the mainnet batch list; a restart the same day does not build again', () => {
    const state = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'site-daily-')), 'site-daily.txt');
    const runs: string[][] = []; let t = new Date('2026-12-29T03:00:00Z');
    const deps = { env: { R0_SITE_DAILY: '1', R0_SITE_DAILY_SCRIPT: '/s/daily.sh' }, now: () => t, stateFile: state, spawn: (c: string, a: string[]) => runs.push([c, ...a]) };
    const hook = siteDaily('/var/www/r0-proof', deps);
    expect(hook()).toBe(true);
    expect(runs).toEqual([['bash', '/s/daily.sh', '/var/www/r0', '/var/www/r0-proof/batches-8453.json']]);
    t = new Date('2026-12-29T23:59:00Z'); expect(hook()).toBe(false);
    expect(siteDaily('/var/www/r0-proof', deps)()).toBe(false); // restarted gateway, same day
    t = new Date('2026-12-30T00:01:00Z'); expect(hook()).toBe(true);
    expect(runs).toHaveLength(2);
    expect(fs.readFileSync(state, 'utf8')).toBe('2026-12-30\n');
  });
});
