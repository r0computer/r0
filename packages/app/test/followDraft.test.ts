// U-follow: following an answer; U-draft: what unsent text may be stored.
import { describe, it, expect } from 'vitest';
import { atEnd, followAfterScroll } from '../src/ui/follow.ts';
import { draftToKeep, MAX_DRAFT } from '../src/lib/draft.ts';

describe('follow', () => {
  const p = (top: number) => ({ top, height: 1000, view: 400 }); // the end is at 600
  it('stops on the first move up and starts again at the end', () => {
    expect(atEnd(p(600))).toBe(true);
    expect(followAfterScroll(true, 600, p(560))).toBe(false);
    expect(followAfterScroll(false, 560, p(570))).toBe(false); // down, not at the end yet
    expect(followAfterScroll(false, 570, p(590))).toBe(true);
  });
  it('content that grew below does not stop it, nor does a rubber-band bounce at the end', () => {
    expect(followAfterScroll(true, 300, p(300))).toBe(true);
    expect(followAfterScroll(true, 640, p(600))).toBe(true);
  });
});
describe('draft', () => {
  it('keeps ordinary text only', () => {
    expect(draftToKeep('hello', {}, false)).toBe('hello');
    expect(draftToKeep('  \n', {}, false)).toBe('');
    expect(draftToKeep('secret', { incognito: true }, false)).toBe('');
    expect(draftToKeep('secret', { ttl: '1h' }, false)).toBe('');
    expect(draftToKeep('old message', { ttl: null }, true)).toBe('');
    expect(draftToKeep('x'.repeat(MAX_DRAFT + 1), {}, false)).toBe('');
  });
});
