import { it, expect } from 'vitest';
import { plainEnter } from '../src/lib/shortcuts.ts';

it('Enter that confirms a word in an input method does not send', () => {
  expect(plainEnter({ key: 'Enter', keyCode: 13 })).toBe(true);
  expect(plainEnter({ key: 'Enter', keyCode: 13, shiftKey: true })).toBe(false);
  expect(plainEnter({ key: 'Enter', keyCode: 229, isComposing: true })).toBe(false);
  expect(plainEnter({ key: 'Enter', keyCode: 229, isComposing: false })).toBe(false); // Safari
  expect(plainEnter({ key: 'a', keyCode: 65 })).toBe(false);
});

it('keys that pick or drop a word in an input method never reach the app (U-ime)', async () => {
  const { installImeGuard, composing } = await import('../src/lib/shortcuts.ts');
  expect(composing({ isComposing: true })).toBe(true);
  expect(composing({ keyCode: 229 })).toBe(true);
  expect(composing({ keyCode: 27 })).toBe(false);
  const w = new EventTarget();
  installImeGuard(w);
  const seen: string[] = [];
  w.addEventListener('keydown', (e) => seen.push((e as any).key), true); // a later window handler (History's Escape)
  w.addEventListener('keydown', (e) => seen.push((e as any).key));
  const press = (key: string, isComposing: boolean, keyCode: number) => {
    const e = Object.assign(new Event('keydown', { cancelable: true }), { key, isComposing, keyCode });
    w.dispatchEvent(e);
    return e.defaultPrevented;
  };
  for (const k of ['Escape', 'Enter', 'ArrowDown', 'ArrowUp', ' ']) expect(press(k, true, 229)).toBe(false);
  press('Enter', false, 229); // Safari: the Enter that finished the word
  expect(seen).toEqual([]);
  press('Escape', false, 27); press('Enter', false, 13); press('a', true, 229); // plain keys and letters pass
  expect(seen).toEqual(['Escape', 'Escape', 'Enter', 'Enter', 'a', 'a']);
});
