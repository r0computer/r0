import { describe, it, expect } from 'vitest';
import { ClipClearer, CLEAR_MS, RETURN_MS, type ClipEnv } from '../src/lib/clipboard.ts';

function env(o: { readGranted?: boolean; realHash?: boolean } = {}) {
  let t = 0; let focus = true; let clip = 'before';
  const timers: { at: number; fn: () => void }[] = [];
  const hs: Record<string, (() => void)[]> = {};
  const e: ClipEnv = {
    write: async (s) => { clip = s; },
    read: async () => clip,
    readAllowed: async () => !!o.readGranted,
    hasFocus: () => focus,
    now: () => t,
    later: (fn, ms) => timers.push({ at: t + ms, fn }),
    on: (ev, fn) => (hs[ev] ??= []).push(fn),
    // deterministic: no off-thread WebCrypto under the fake clock (FNV-1a; the real SHA-256 is tested below)
    ...(o.realHash ? {} : { hash: async (s: string) => { let h = 0x811c9dc5; for (const ch of s) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0; return h.toString(16); } }),
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    e, get clip() { return clip; }, set clip(v) { clip = v; },
    fire: async (ev: string) => { for (const f of hs[ev] ?? []) f(); await flush(); },
    blur: async () => { focus = false; for (const f of hs.blur ?? []) f(); await flush(); },
    focus: async () => { focus = true; for (const f of hs.focus ?? []) f(); await flush(); },
    advance: async (ms: number) => { t += ms; for (const x of timers.splice(0).filter((x) => { if (x.at <= t) return true; timers.push(x); return false; })) x.fn(); await flush(); await flush(); },
  };
}

describe('copied chat text (item 115)', () => {
  it('the real setting is off by default', async () => {
    const m = new Map<string, string>();
    (globalThis as any).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) };
    const v = env(); const c = new ClipClearer(v.e);
    await c.copy('answer'); await v.advance(CLEAR_MS * 2);
    expect(v.clip).toBe('answer'); expect(c.results).toEqual([]);
  });
  it('off by default: copies and never clears', async () => {
    const v = env(); const c = new ClipClearer(v.e, () => false);
    expect(await c.copy('answer')).toBe(true);
    await v.advance(CLEAR_MS * 2);
    expect(v.clip).toBe('answer');
  });
  it('tab kept focus for a minute: cleared', async () => {
    const v = env(); const c = new ClipClearer(v.e, () => true);
    await c.copy('answer');
    await v.advance(CLEAR_MS - 1); expect(v.clip).toBe('answer');
    await v.advance(1); expect(v.clip).toBe(''); expect(c.results).toEqual(['cleared']);
  });
  it('a copy, cut or context menu in the page since: kept', async () => {
    for (const ev of ['copy', 'cut', 'contextmenu']) {
      const v = env(); const c = new ClipClearer(v.e, () => true);
      await c.copy('answer'); v.clip = 'something the user selected'; await v.fire(ev);
      await v.advance(CLEAR_MS);
      expect(v.clip).toBe('something the user selected'); expect(c.results).toEqual(['kept-other-copy']);
    }
  });
  it('focus lost, no read permission: never cleared, never prompts', async () => {
    const v = env(); const c = new ClipClearer(v.e, () => true);
    await c.copy('answer'); await v.blur(); v.clip = 'copied in another app';
    await v.advance(CLEAR_MS); await v.focus();
    expect(v.clip).toBe('copied in another app'); expect(c.results).toEqual(['kept-unknown']);
  });
  it('focus lost, read allowed: cleared on return only if the clipboard still holds r0 text', async () => {
    const v = env({ readGranted: true }); const c = new ClipClearer(v.e, () => true);
    await c.copy('answer'); await v.blur(); await v.advance(CLEAR_MS + 5000); await v.focus();
    expect(v.clip).toBe(''); expect(c.results).toEqual(['cleared']);
    const w = env({ readGranted: true }); const d = new ClipClearer(w.e, () => true);
    await d.copy('answer'); await w.blur(); w.clip = 'other'; await w.advance(CLEAR_MS); await w.focus();
    expect(w.clip).toBe('other'); expect(d.results).toEqual(['kept-unknown']);
  });
  it('quick return within the minute: the timer checks by reading, not by focus alone', async () => {
    const v = env(); const c = new ClipClearer(v.e, () => true);
    await c.copy('answer'); await v.blur(); v.clip = 'other'; await v.focus();
    await v.advance(CLEAR_MS);
    expect(v.clip).toBe('other'); expect(c.results).toEqual(['kept-unknown']);
  });
  it('return after ten minutes: kept; a new copy replaces the old one', async () => {
    const v = env({ readGranted: true }); const c = new ClipClearer(v.e, () => true);
    await c.copy('answer'); await v.blur(); await v.advance(RETURN_MS + 1); await v.focus();
    expect(v.clip).toBe('answer'); expect(c.results).toEqual(['kept-expired']);
    await c.copy('one'); await v.advance(1000); await c.copy('two'); await v.advance(CLEAR_MS - 1000);
    expect(v.clip).toBe('two'); await v.advance(1000); expect(v.clip).toBe('');
    expect(c.results).toEqual(['kept-expired', 'replaced', 'cleared']);
  });
  it('read allowed: even with focus kept, an outside write (clipboard sync) is never cleared', async () => {
    const v = env({ readGranted: true }); const c = new ClipClearer(v.e, () => true);
    await c.copy('answer'); v.clip = 'synced from the phone'; await v.advance(CLEAR_MS);
    expect(v.clip).toBe('synced from the phone'); expect(c.results).toEqual(['kept-unknown']);
  });
  it('quick return with read allowed and the same text: cleared at the minute', async () => {
    const v = env({ readGranted: true }); const c = new ClipClearer(v.e, () => true);
    await c.copy('answer'); await v.blur(); await v.focus(); await v.advance(CLEAR_MS);
    expect(v.clip).toBe(''); expect(c.results).toEqual(['cleared']);
  });
  it('away for good: forgotten after ten minutes without coming back', async () => {
    const v = env({ readGranted: true }); const c = new ClipClearer(v.e, () => true);
    await c.copy('answer'); await v.blur(); await v.advance(CLEAR_MS); await v.advance(RETURN_MS);
    expect(c.results).toEqual(['kept-expired']);
    await v.focus(); expect(v.clip).toBe('answer');
  });
  it('lock forgets without writing; panic clears at once by the same rules', async () => {
    const v = env(); const c = new ClipClearer(v.e, () => true);
    await c.copy('answer'); await c.dispose();
    await v.advance(CLEAR_MS); expect(v.clip).toBe('answer'); expect(c.results).toEqual(['dropped']);
    await c.copy('second'); await c.dispose(true); expect(v.clip).toBe(''); expect(c.results).toEqual(['dropped', 'cleared']);
    const w = env(); const d = new ClipClearer(w.e, () => true);
    await d.copy('answer'); await w.blur(); w.clip = 'other'; await w.focus(); await d.dispose(true);
    expect(w.clip).toBe('other'); expect(d.results).toEqual(['kept-unknown']);
  });
  it('keeps a hash, never the copied text', async () => {
    const v = env({ realHash: true }); const c = new ClipClearer(v.e, () => true);
    await c.copy('a very secret answer');
    expect(JSON.stringify((c as any).pending)).not.toContain('secret');
  });
  it('a failed write is reported, not thrown', async () => {
    const v = env(); let n = 0; const e = { ...v.e, write: async (s: string) => { if (n++) throw new Error('no activation'); v.clip = s; } };
    const c = new ClipClearer(e, () => true);
    await c.copy('answer'); await v.advance(CLEAR_MS);
    expect(c.results).toEqual(['failed']); expect(v.clip).toBe('answer');
  });
});
