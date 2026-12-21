import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paced } from '../src/lib/paced.ts';

describe('U-longchat: drawing an answer while it arrives', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it('draws the first change at once and a burst of 500 words once more', () => {
    let text = 0; const drawn: number[] = [];
    const p = paced(() => drawn.push(text), 50);
    for (let i = 0; i < 500; i++) { text++; p.changed(); }
    expect(drawn).toEqual([1]);
    vi.advanceTimersByTime(50);
    expect(drawn).toEqual([1, 500]);
  });
  it('the last change is always drawn, and nothing is drawn without a change', () => {
    let text = 0; const drawn: number[] = [];
    const p = paced(() => drawn.push(text), 50);
    for (let i = 0; i < 10; i++) { text++; p.changed(); vi.advanceTimersByTime(20); }
    vi.advanceTimersByTime(1000);
    expect(drawn.at(-1)).toBe(10);
    expect(drawn.length).toBeLessThanOrEqual(6);
    const n = drawn.length; vi.advanceTimersByTime(1000); expect(drawn.length).toBe(n);
    text++; p.changed(); expect(drawn.at(-1)).toBe(11); // after a pause: at once again
  });
  it('stop: a waiting draw cannot overwrite the final state', () => {
    let n = 0; const p = paced(() => { n++; }, 50);
    p.changed(); p.changed(); p.stop(); vi.advanceTimersByTime(1000);
    expect(n).toBe(1);
  });
});
