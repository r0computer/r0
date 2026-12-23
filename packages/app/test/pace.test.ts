// Item 72: the pace default follows Save-Data; an explicit choice (and item 64's stored "off") wins.
import { describe, it, expect, beforeEach } from 'vitest';
import { paceOn, setPaceOn, paceChoice } from '../src/lib/pace.ts';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
});
const saveData = (on: boolean | undefined) => Object.defineProperty(globalThis, 'navigator', { value: on === undefined ? {} : { connection: { saveData: on } }, configurable: true });

describe('answer pace default', () => {
  it('on by default, off when the browser asks to save data', () => {
    saveData(undefined); expect(paceOn()).toBe(true);
    saveData(false); expect(paceOn()).toBe(true);
    saveData(true); expect(paceOn()).toBe(false);
    expect(paceChoice()).toBeUndefined();
  });
  it('an explicit choice wins either way, and replaces the old stored "off"', () => {
    saveData(true); setPaceOn(true); expect(paceOn()).toBe(true);
    saveData(false); setPaceOn(false); expect(paceOn()).toBe(false);
    store.clear(); store.set('r0-pace-off', '1'); expect(paceOn()).toBe(false);
    setPaceOn(true); expect(store.has('r0-pace-off')).toBe(false); expect(paceOn()).toBe(true);
  });
});

describe('U-speed2: Hide answer timing', () => {
  it('Standard by default, Strict and Off when chosen; Save-Data gives Off until a choice', async () => {
    const { paceSetting, setPaceSetting, paceRequest } = await import('../src/lib/pace.ts');
    saveData(undefined); expect(paceSetting()).toBe('standard'); expect(paceRequest()).toBe('standard');
    setPaceSetting('strict'); expect(paceSetting()).toBe('strict'); expect(paceRequest()).toBe('strict');
    setPaceSetting('off'); expect(paceSetting()).toBe('off'); expect(paceRequest()).toBe(false);
    setPaceSetting('standard'); expect(paceSetting()).toBe('standard'); expect(store.has('r0-pace-mode')).toBe(false);
    store.clear(); saveData(true); expect(paceSetting()).toBe('off');
    setPaceSetting('strict'); expect(paceSetting()).toBe('strict');
    store.clear(); store.set('r0-pace', '1'); saveData(false); expect(paceSetting()).toBe('standard'); // users of the old switch
  });
});
