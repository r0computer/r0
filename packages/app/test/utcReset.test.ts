import { describe, expect, it } from 'vitest';
import { untilUtcMidnight, withLocalReset } from '../src/lib/utcReset.ts';

const at = (iso: string) => new Date(iso);

describe('U-tz: the daily UTC reset in the user\'s own clock', () => {
  it('gives the local time and the wait', () => {
    expect(untilUtcMidnight(at('2026-12-23T15:31:00Z'), 'Europe/Istanbul')).toBe('03:00 your time, in 8 hours 29 minutes');
    expect(untilUtcMidnight(at('2026-12-23T15:31:00Z'), 'America/Los_Angeles')).toBe('16:00 your time, in 8 hours 29 minutes');
    expect(untilUtcMidnight(at('2026-12-23T15:31:00Z'), 'Asia/Kolkata')).toBe('05:30 your time, in 8 hours 29 minutes');
  });
  it('says only the wait on a UTC clock, also in zones that are UTC in winter', () => {
    expect(untilUtcMidnight(at('2026-12-23T23:00:00Z'), 'UTC')).toBe('in 1 hour');
    expect(untilUtcMidnight(at('2026-12-23T23:59:30Z'), 'Europe/London')).toBe('in 1 minute');
    expect(untilUtcMidnight(at('2026-07-01T22:45:00Z'), 'Europe/London')).toBe('01:00 your time, in 1 hour 15 minutes');
  });
  it('at 00:00 UTC exactly the next reset is a day away', () => {
    expect(untilUtcMidnight(at('2026-12-24T00:00:00Z'), 'UTC')).toBe('in 24 hours');
  });
  it('adds a sentence only to texts that name the UTC reset', () => {
    const t = "Today's free credits are used up. They reset at 00:00 UTC. You can also use a code or buy credits.";
    expect(withLocalReset(t, at('2026-12-23T15:31:00Z'), 'Asia/Tokyo')).toBe(`${t} (00:00 UTC is 09:00 your time, in 8 hours 29 minutes.)`);
    expect(withLocalReset('More are given from midnight UTC. Nothing was sent.', at('2026-12-23T23:30:00Z'), 'UTC')).toMatch(/\(00:00 UTC is in 30 minutes\.\)$/);
    expect(withLocalReset('The code did not work.')).toBe('The code did not work.');
  });
});
