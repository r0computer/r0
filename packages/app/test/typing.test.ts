import { describe, it, expect, beforeEach } from 'vitest';
import { textFieldProps, spellcheckOn, setSpellcheckOn, onSpellcheckChange } from '../src/lib/typing.ts';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
});

describe('browser typing helpers (item 114)', () => {
  it('spell check, writing suggestions and form history are off by default', () => {
    expect(spellcheckOn()).toBe(false);
    expect(textFieldProps()).toMatchObject({ spellcheck: false, writingsuggestions: 'false', autocomplete: 'off', autocorrect: false });
  });
  it('the user can turn spell check back on; writing suggestions stay off; listeners hear it', () => {
    let heard = 0;
    const off = onSpellcheckChange(() => heard++);
    setSpellcheckOn(true);
    expect(spellcheckOn()).toBe(true);
    expect(textFieldProps()).toMatchObject({ spellcheck: true, writingsuggestions: 'false' });
    setSpellcheckOn(false);
    expect(store.has('r0-spellcheck')).toBe(false);
    off(); setSpellcheckOn(true);
    expect(heard).toBe(2);
  });
});
