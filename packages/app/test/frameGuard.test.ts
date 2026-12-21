import { describe, it, expect } from 'vitest';
import { isFramed } from '../src/frameGuard.ts';

describe('frame guard (item 123)', () => {
  it('is framed when self is not top, or when top cannot be read', () => {
    const w: any = {}; w.self = w; w.top = w;
    expect(isFramed(w)).toBe(false);
    expect(isFramed({ self: {}, top: {} })).toBe(true);
    const hidden = { self: {}, get top(): unknown { throw new DOMException('Blocked a frame', 'SecurityError'); } };
    expect(isFramed(hidden)).toBe(true);
  });
});
