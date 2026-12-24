import { describe, it, expect } from 'vitest';
import { summarizeDevices, validDeviceHead } from '../src/lib/deviceHeads.ts';

const r = (status: any, detail = 'd') => ({ status, detail });
describe('key log heads of your other devices', () => {
  it('passes when every device saw the same log (or an earlier or later state), fails on a split, warns on doubtful heads', () => {
    expect(summarizeDevices([])).toBeUndefined();
    const ok = summarizeDevices([{ id: 'aaaa1111bbbb2222', at: '2026-12-19T10:00:00Z', r: r('same') }, { id: 'cccc3333dddd4444', at: '2026-12-18T10:00:00Z', r: r('older') }], undefined, Date.parse('2026-12-20T00:00:00Z'))!; // fixed now: the heads must not go stale with the calendar (SA-timebomb)
    expect(ok.status).toBe('pass');
    expect(ok.detail).toMatch(/2 other devices: device aaaa \(head of 2026-12-19 10:00\) same, device cccc .* earlier state/);
    expect(summarizeDevices([{ id: 'aaaa1111bbbb2222', at: 't', r: r('unproven', 'no proof') }])!.status).toBe('warn');
    const split = summarizeDevices([{ id: 'aaaa1111bbbb2222', at: 't', r: r('same') }, { id: 'cccc3333dddd4444', at: 't', r: r('split', 'r0 signed two different logs') }])!;
    expect(split.status).toBe('fail');
    expect(split.detail).toMatch(/r0 showed device cccc .* a different log: r0 signed two different logs/);
  });
  it('a device whose head stopped advancing warns after 14 days and is dropped after 60 (review 97d)', () => {
    const now = Date.parse('2026-12-20T00:00:00Z');
    const fresh = { id: 'aaaa1111bbbb2222', at: '2026-12-19T10:00:00Z', r: r('same') };
    const stale = { id: 'cccc3333dddd4444', at: '2026-11-30T10:00:00Z', r: r('older') };
    const gone = { id: 'eeee5555ffff6666', at: '2026-10-01T10:00:00Z', r: r('older') };
    const w = summarizeDevices([fresh, stale], undefined, now)!;
    expect(w.status).toBe('warn');
    expect(w.detail).toMatch(/no newer key log head from device cccc .* for over 14 days: either that device was not used, or r0 is withholding its new heads/);
    expect(summarizeDevices([fresh, gone], undefined, now)!.status).toBe('pass');
    expect(summarizeDevices([gone], undefined, now)).toBeUndefined();
    expect(summarizeDevices([fresh, { ...stale, r: r('split', 'two logs') }], undefined, now)!.status).toBe('fail'); // a split still fails first
  });
  it('accepts only well-formed entries from sync data', () => {
    const code = 'r0head1:3:' + 'ab'.repeat(32) + ':2026-12-19T10:00:00Z:0x' + '11'.repeat(65);
    expect(validDeviceHead({ id: 'aaaa1111bbbb2222', at: '2026-12-19T10:00:00Z', code })).toBe(true);
    for (const bad of [{ id: 'x', at: 't', code }, { id: 'aaaa1111bbbb2222', at: 't', code: 'hello' }, { id: 'aaaa1111bbbb2222', at: 'x'.repeat(50), code }, null]) expect(validDeviceHead(bad)).toBe(false);
  });
});
