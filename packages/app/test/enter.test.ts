import { it, expect } from 'vitest';
import { plainEnter } from '../src/lib/shortcuts.ts';

it('Enter that confirms a word in an input method does not send', () => {
  expect(plainEnter({ key: 'Enter', keyCode: 13 })).toBe(true);
  expect(plainEnter({ key: 'Enter', keyCode: 13, shiftKey: true })).toBe(false);
  expect(plainEnter({ key: 'Enter', keyCode: 229, isComposing: true })).toBe(false);
  expect(plainEnter({ key: 'Enter', keyCode: 229, isComposing: false })).toBe(false); // Safari
  expect(plainEnter({ key: 'a', keyCode: 65 })).toBe(false);
});
