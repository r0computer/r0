// SA-logkeep: the gateway's own log keeps 13 days of lines (privacy policy: 14 days or less).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { trimText, trimLogFile, lineTime, pm2LogFiles, KEEP_DAYS } from '../src/logTrim.ts';

const now = Date.parse('2027-01-20T12:00:00Z');
const at = (iso: string, ev = 'http') => `{"t":"${iso}","event":"${ev}"}`;

describe('log trim', () => {
  it('reads the minute time of a log line', () => {
    expect(lineTime(at('2027-01-01T05:07'))).toBe(Date.parse('2027-01-01T05:07:00Z'));
    expect(lineTime('r0 gateway: MAIN2 mainnet purchases off')).toBeUndefined();
    expect(lineTime('{"event":"x","t":"2027-01-01T05:07"}')).toBeUndefined();
  });

  it('drops lines older than the window and keeps the rest in order', () => {
    const old = [at('2027-01-01T00:00'), at('2027-01-07T11:59')];
    const keep = [at('2027-01-07T12:00'), at('2027-01-20T11:00', 'chat')];
    const out = trimText([...old, ...keep].join('\n') + '\n', now);
    expect(out).toBe(keep.join('\n') + '\n');
    expect(Date.parse('2027-01-07T12:00Z')).toBe(now - KEEP_DAYS * 86_400_000);
  });

  it('leaves a short log untouched (same string) and keeps a half-written last line', () => {
    const t = at('2027-01-19T00:00') + '\n' + at('2027-01-20T00:00');
    expect(trimText(t, now)).toBe(t);
    const t2 = at('2026-12-01T00:00') + '\n' + at('2027-01-19T00:00') + '\n{"t":"2027-01-20T1';
    expect(trimText(t2, now)).toBe(at('2027-01-19T00:00') + '\n{"t":"2027-01-20T1');
  });

  it('removes untimed lines sitting among old lines and empties a log that is all old', () => {
    const t = [at('2026-12-01T00:00'), 'notice', at('2026-12-02T00:00')].join('\n') + '\n';
    expect(trimText(t, now)).toBe('');
  });

  it('keeps only the last untimed lines of a log without times (stderr notices)', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `notice ${i}`);
    expect(trimText(lines.join('\n') + '\n', now, KEEP_DAYS, 5)).toBe(lines.slice(15).join('\n') + '\n');
    expect(trimText(lines.slice(0, 3).join('\n') + '\n', now, KEEP_DAYS, 5)).toBe(lines.slice(0, 3).join('\n') + '\n');
  });

  it('trims a file in place, and new appends from another open handle land after the kept lines', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r0-logtrim-'));
    const f = path.join(dir, 'out.log');
    fs.writeFileSync(f, [at('2026-12-01T00:00'), at('2027-01-19T00:00')].join('\n') + '\n');
    const fd = fs.openSync(f, 'a'); // like pm2's append stream
    expect(trimLogFile(f, now)).toBeGreaterThan(0);
    fs.writeSync(fd, at('2027-01-20T12:00') + '\n'); fs.closeSync(fd);
    expect(fs.readFileSync(f, 'utf8')).toBe(at('2027-01-19T00:00') + '\n' + at('2027-01-20T12:00') + '\n');
    expect(trimLogFile(f, now)).toBe(0);
    expect(trimLogFile(path.join(dir, 'missing.log'), now)).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('finds the files pm2 writes, and none outside pm2', () => {
    expect(pm2LogFiles({ pm_out_log_path: '/a/out.log', pm_err_log_path: '/a/err.log' })).toEqual(['/a/out.log', '/a/err.log']);
    expect(pm2LogFiles({ pm_out_log_path: '/dev/null' })).toEqual([]);
    expect(pm2LogFiles({})).toEqual([]);
  });
});
