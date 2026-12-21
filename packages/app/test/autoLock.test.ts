import { describe, it, expect } from 'vitest';
import { IdleLock, lockLabel, LOCK_CHOICES } from '../src/lib/autoLock.ts';
const MIN = 60_000;
function rig(minutes: number) {
  const s = { t: 0, busy: false, minutes, locked: [] as number[] };
  const w = new IdleLock({ minutes: () => s.minutes, busy: () => s.busy, lock: (m) => s.locked.push(m), now: () => s.t });
  return { s, w };
}
describe('IdleLock (U-autolock)', () => {
  it('never locks when off', () => { const { s, w } = rig(0); s.t = 1e12; w.check(); w.touch(); expect(s.locked).toEqual([]); });
  it('locks after the time without use; use before that starts the time again', () => {
    const { s, w } = rig(5);
    s.t = 4 * MIN; w.touch(); s.t = 8 * MIN; w.check(); expect(s.locked).toEqual([]);
    s.t = 9 * MIN; w.check(); expect(s.locked).toEqual([5]);
  });
  it('the first touch after a long pause (timers stopped) locks instead of extending', () => { const { s, w } = rig(15); s.t = 60 * MIN; w.touch(); expect(s.locked).toEqual([15]); });
  it('waits for an answer being written, then locks, also when touched meanwhile', () => {
    const { s, w } = rig(5);
    s.busy = true; s.t = 6 * MIN; w.check(); w.touch(); expect(s.locked).toEqual([]);
    s.busy = false; w.check(); expect(s.locked).toEqual([5]);
  });
  it('labels', () => expect(LOCK_CHOICES.map(lockLabel)).toEqual(['never', '5 min', '15 min', '1 hour']));
});
