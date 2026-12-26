import { describe, it, expect } from 'vitest';
import { setNotice, noticeOn, answerEnded, DONE_KEY } from '../src/lib/doneNotice.ts';

function env(perm = 'default', answer = 'granted', reg = true) {
  const store = new Map<string, string>(), shown: any[] = [];
  const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } as any;
  const N: any = function (t: string, o: any) { shown.push(['page', t, o]); }; N.permission = perm; N.requestPermission = async () => (N.permission = answer);
  const sw = { getRegistration: async () => (reg ? { showNotification: async (t: string, o: any) => { shown.push(['worker', t, o]); } } : undefined) } as any;
  const doc = { visibilityState: 'hidden' };
  return { e: { ls, N, sw, doc }, shown, store, doc };
}

describe('NIGHT-1v: answer ready notice', () => {
  it('off by default; turning it on asks once, then a background answer gives a notice without its text', async () => {
    const x = env();
    expect(noticeOn(x.e)).toBe(false); expect(await answerEnded(true, x.e)).toBe(false);
    expect(await setNotice(true, x.e)).toMatch(/^On\. The notice says only/); expect(x.store.get(DONE_KEY)).toBe('1');
    expect(await answerEnded(true, x.e)).toBe(true);
    expect(x.shown).toEqual([['worker', 'r0', { body: 'Your answer is ready.', tag: 'r0-answer', icon: '/icons/icon-192.png' }]]);
    await answerEnded(false, x.e); expect(x.shown[1][2].body).toBe('The answer stopped. Open r0 to see why.');
  });
  it('nothing while r0 is on screen; turned off, nothing', async () => {
    const x = env('granted'); await setNotice(true, x.e);
    x.doc.visibilityState = 'visible'; expect(await answerEnded(true, x.e)).toBe(false);
    x.doc.visibilityState = 'hidden'; await setNotice(false, x.e); expect(await answerEnded(true, x.e)).toBe(false);
    expect(x.shown).toEqual([]);
  });
  it('a refused permission says how to allow it and stays off; without a worker the page shows it (desktop)', async () => {
    const x = env('default', 'denied');
    expect(await setNotice(true, x.e)).toMatch(/blocked for r0/); expect(noticeOn(x.e)).toBe(false);
    const y = env('granted', 'granted', false); await setNotice(true, y.e); await answerEnded(true, y.e);
    expect(y.shown[0][0]).toBe('page');
    expect(await setNotice(true, { ls: y.e.ls } as any)).toMatch(/cannot show notices/);
  });
});
