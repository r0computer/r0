import { describe, it, expect } from 'vitest';
import { focusLost } from '../src/lib/focusLost.ts';

describe('NIGHT-49a focusLost', () => {
  const body = { isConnected: true } as unknown as HTMLElement;
  it('is true when the focus is on the page itself or nowhere', () => {
    expect(focusLost({ activeElement: body, body } as any)).toBe(true);
    expect(focusLost({ activeElement: null, body } as any)).toBe(true);
  });
  it('is true when the focused element was removed', () => {
    expect(focusLost({ activeElement: { isConnected: false }, body } as any)).toBe(true);
  });
  it('never takes the focus from an element that still has it', () => {
    expect(focusLost({ activeElement: { isConnected: true }, body } as any)).toBe(false);
  });
});
