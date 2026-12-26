// NIGHT-1s: iPhone / iPad Safari outside the Home Screen gets the Home Screen tip once; nobody else does.
import { describe, expect, it } from 'vitest';
import { homeTipFor, homeTipText } from '../src/lib/keepStorage.ts';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.2 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.2 Safari/605.1.15';
const CRIOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36';

describe('NIGHT-1s Home Screen tip', () => {
  it('iPhone and iPad Safari, not from the Home Screen', () => {
    expect(homeTipFor(IPHONE, false, 5)).toBe('iPhone');
    expect(homeTipFor(IPAD, false, 5)).toBe('iPad');
    expect(homeTipFor(IPHONE, true, 5)).toBeUndefined();
  });
  it('not on a Mac, Android, Chrome or Firefox on iOS', () => {
    expect(homeTipFor(IPAD, false, 0)).toBeUndefined(); // a Mac: no touch screen
    expect(homeTipFor(ANDROID, false, 5)).toBeUndefined();
    expect(homeTipFor(CRIOS, false, 5)).toBeUndefined();
  });
  it('says what happens and how to avoid it', () => {
    expect(homeTipText('iPhone')).toBe("Safari deletes r0's data on this iPhone after seven days of Safari use without opening r0, and your history exists only here. To keep it, add r0 to your Home Screen: tap Share, then Add to Home Screen.");
  });
});
