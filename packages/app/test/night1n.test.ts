// NIGHT-1n: on a phone's on-screen keyboard Return makes a new line (there is no Shift+Enter there); Send sends.
import { describe, it, expect } from 'vitest';
import { sendEnter, touchKeyboardOnly } from '../src/lib/shortcuts.ts';

const mm = (coarse: boolean, fine: boolean) => (q: string) => ({ matches: q.includes('any-pointer: fine') ? fine : q.includes('pointer: coarse') ? coarse : false });
const E = { key: 'Enter' };
describe('NIGHT-1n Return on phones', () => {
  it('touch-only: a phone or tablet with no keyboard, mouse or trackpad', () => {
    expect(touchKeyboardOnly(mm(true, false))).toBe(true);
    expect(touchKeyboardOnly(mm(true, true))).toBe(false);   // tablet with a trackpad keyboard
    expect(touchKeyboardOnly(mm(false, true))).toBe(false);  // desktop
    expect(touchKeyboardOnly(() => ({ matches: false }))).toBe(false); // no matchMedia: desktop rules
  });
  it('desktop: Enter sends, Shift+Enter is a new line, unchanged', () => {
    expect(sendEnter(E, false)).toBe(true);
    expect(sendEnter({ ...E, shiftKey: true }, false)).toBe(false);
  });
  it('phone: Return is a new line; Ctrl or Cmd+Enter still sends (a keyboard attached)', () => {
    expect(sendEnter(E, true)).toBe(false);
    expect(sendEnter({ ...E, ctrlKey: true }, true)).toBe(true);
    expect(sendEnter({ ...E, metaKey: true }, true)).toBe(true);
  });
  it('a word still being written in an input method never sends', () => {
    expect(sendEnter({ ...E, isComposing: true }, false)).toBe(false);
    expect(sendEnter({ ...E, keyCode: 229, ctrlKey: true }, true)).toBe(false);
  });
});
