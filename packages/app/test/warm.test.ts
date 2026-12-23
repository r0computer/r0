// U-speed: keepWarm renews the check of the model a message would go to, only while r0 is shown and in use.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { keepWarm } from '../src/lib/warm.ts';

const ls: Record<string, ((e?: unknown) => void)[]> = {};
const on = (k: string, f: any) => { (ls[k] ??= []).push(f); };
const off = (k: string, f: any) => { ls[k] = (ls[k] ?? []).filter((g) => g !== f); };
const fire = (k: string) => { for (const f of ls[k] ?? []) f(); };
const doc = { visibilityState: 'visible', addEventListener: on, removeEventListener: off };

describe('keepWarm (U-speed)', () => {
  beforeEach(() => {
    for (const k of Object.keys(ls)) delete ls[k];
    vi.useFakeTimers();
    vi.stubGlobal('document', doc); doc.visibilityState = 'visible';
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('addEventListener', (k: string, f: any) => on('w:' + k, f));
    vi.stubGlobal('removeEventListener', (k: string, f: any) => off('w:' + k, f));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function rig(o: { model?: string; hold?: boolean } = {}) {
    const s = { t: 0, calls: [] as string[], done: [] as string[], model: o.model ?? 'm', hold: !!o.hold, due: true };
    const stop = keepWarm({
      model: () => s.model || undefined, now: () => s.t, periodMs: 1000, idleMs: 30_000, hold: () => s.hold,
      renew: (m) => { s.calls.push(m); return s.due ? Promise.resolve('fresh') : undefined; },
      done: (m, r) => s.done.push(`${m}:${r}`),
    });
    return { s, stop };
  }

  it('asks every period while shown, and reports a finished renewal', async () => {
    const { s, stop } = rig();
    vi.advanceTimersByTime(3000);
    expect(s.calls).toEqual(['m', 'm', 'm']);
    await Promise.resolve(); await Promise.resolve();
    expect(s.done[0]).toBe('m:fresh');
    stop();
    vi.advanceTimersByTime(3000);
    expect(s.calls).toHaveLength(3); // stopped: no timer, no listeners
    fire('w:focus'); expect(s.calls).toHaveLength(3);
  });

  it('coming back to the front and touching the page renew at once', () => {
    const { s } = rig();
    doc.visibilityState = 'hidden'; vi.advanceTimersByTime(5000); fire('visibilitychange');
    expect(s.calls).toEqual([]); // hidden: nothing
    doc.visibilityState = 'visible'; fire('visibilitychange');
    expect(s.calls).toEqual(['m']);
    fire('w:pageshow'); fire('w:pointerdown'); fire('w:keydown'); fire('w:focus');
    expect(s.calls).toHaveLength(5);
  });

  it('waits while held (an answer is written, strict mode), offline, or with nothing to check', () => {
    const a = rig({ hold: true }); vi.advanceTimersByTime(2000); expect(a.s.calls).toEqual([]); a.stop();
    const b = rig({ model: '' }); vi.advanceTimersByTime(2000); expect(b.s.calls).toEqual([]); b.stop();
    vi.stubGlobal('navigator', { onLine: false });
    const c = rig(); vi.advanceTimersByTime(2000); expect(c.s.calls).toEqual([]); c.stop();
  });

  it('nobody touched r0 for the idle time: no renewals until the next touch', () => {
    const { s } = rig();
    s.t = 31_000; vi.advanceTimersByTime(3000);
    expect(s.calls).toEqual([]);
    fire('w:pointerdown');
    expect(s.calls).toEqual(['m']);
  });
});
