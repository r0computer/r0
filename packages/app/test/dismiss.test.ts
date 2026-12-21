import { describe, it, expect } from 'vitest';
import { swipeCloses, SWIPE_DIST } from '../src/ui/dismiss.ts';
import { ttlPillText, TTL_CHOICES } from '../src/ui/TtlPicker.tsx';

describe('swipe to close (U-dismiss)', () => {
  it('closes past the distance, or on a quick flick, never on a small or slow drag', () => {
    expect(swipeCloses(SWIPE_DIST, 1000)).toBe(true);
    expect(swipeCloses(40, 50)).toBe(true);        // flick: 0.8 px/ms
    expect(swipeCloses(40, 400)).toBe(false);      // slow, short
    expect(swipeCloses(20, 10)).toBe(false);       // a twitch is not a flick
    expect(swipeCloses(0, 0)).toBe(false);
  });
});

describe('U-composer: the disappearing pill', () => {
  it('says the timer in one short line', () => {
    expect(ttlPillText(null)).toBe('Disappearing: off');
    expect(ttlPillText('1d')).toBe('Disappearing: 1d');
    expect(ttlPillText('1d', '23h')).toBe('Disappearing: 1d · 23h left');
    expect(ttlPillText(null, '5m')).toBe('Disappearing: off');
    expect(TTL_CHOICES.map((c) => c[1])).toEqual(['Off', '1 hour', '1 day', '1 week']);
  });
});
