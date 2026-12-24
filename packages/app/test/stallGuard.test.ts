import { describe, it, expect, vi, afterEach } from 'vitest';
import { stallGuard, StalledError, STALL_MS, STALLED_TEXT } from '../src/lib/stallGuard.ts';
import { plainLimitError, CUT_OFF_TEXT } from '../src/lib/limits.ts';
import { plainNetError, NO_CONNECTION_TEXT } from '../src/lib/netError.ts';
import { runShielded, setShieldedTransport } from '../src/lib/shieldTurn.ts';
import type { Config, Model } from '../src/lib/api.ts';
import type { Chat } from '../src/lib/chats.ts';

// A clock the test moves by hand, with a page that can be hidden and shown.
function fakeClock() {
  let hidden = false; const shown = new Set<() => void>();
  return {
    now: () => Date.now(), hidden: () => hidden, // Date follows vitest's fake timers
    onShown: (f: () => void) => { shown.add(f); return () => shown.delete(f); },
    hide() { hidden = true; }, show() { hidden = false; for (const f of shown) f(); },
    tick(ms: number) { return vi.advanceTimersByTimeAsync(ms); },
  };
}
/** A stream that yields `first`, then waits until its signal ends (a dead socket that only the signal can close). */
function silentAfter(first: string[], seen: { signal?: AbortSignal; closed?: boolean }) {
  return (signal: AbortSignal) => (async function* () {
    seen.signal = signal;
    try {
      for (const x of first) yield x;
      await new Promise((_, rej) => signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), { once: true }));
    } finally { seen.closed = true; }
  })();
}
async function drain<T>(g: AsyncIterable<T>, out: T[]) { for await (const x of g) out.push(x); }

afterEach(() => { vi.useRealTimers(); setShieldedTransport(undefined); });

describe('SA-netdrop: a silent connection ends with a plain sentence', () => {
  it('passes events through and ends normally when the stream ends', async () => {
    const out: string[] = [];
    await drain(stallGuard(async function* () { yield 'a'; yield 'b'; }), out);
    expect(out).toEqual(['a', 'b']);
  });

  it('a stream silent for the limit is aborted, its signal ends, and the words that arrived stay', async () => {
    vi.useFakeTimers();
    const clock = fakeClock(), seen: { signal?: AbortSignal; closed?: boolean } = {}, out: string[] = [];
    const run = drain(stallGuard(silentAfter(['Hello', ' wor'], seen), undefined, { clock }), out);
    const result = run.then(() => 'ended', (e) => e);
    await clock.tick(STALL_MS - 1000);
    expect(out).toEqual(['Hello', ' wor']);
    expect(seen.signal?.aborted).toBe(false);
    await clock.tick(1000);
    const e = await result;
    expect(e).toBeInstanceOf(StalledError);
    expect(e.message).toBe(STALLED_TEXT);
    expect(seen.signal?.aborted).toBe(true);
    expect(seen.closed).toBe(true);
  });

  it('every event starts the count again', async () => {
    vi.useFakeTimers();
    const clock = fakeClock(); let go: () => void = () => {};
    const out: string[] = [];
    const src = async function* () { for (let i = 0; i < 3; i++) { await new Promise<void>((r) => (go = r)); yield String(i); } };
    const run = drain(stallGuard(src, undefined, { clock }), out).then(() => 'ended', (e) => e);
    for (let i = 0; i < 3; i++) { await clock.tick(STALL_MS - 5000); go(); await vi.advanceTimersByTimeAsync(0); }
    expect(await run).toBe('ended');
    expect(out).toEqual(['0', '1', '2']);
  });

  it('time while the page is hidden does not count; the count starts when the page shows again', async () => {
    vi.useFakeTimers();
    const clock = fakeClock(), seen: { signal?: AbortSignal } = {};
    const run = drain(stallGuard(silentAfter(['x'], seen), undefined, { clock }), []).then(() => 'ended', (e) => e);
    clock.hide();
    await clock.tick(10 * STALL_MS); // a phone in a pocket for 12 minutes
    expect(seen.signal?.aborted).toBe(false);
    clock.show();
    await clock.tick(STALL_MS - 1000);
    expect(seen.signal?.aborted).toBe(false); // data read after the page came back would still be in time
    await clock.tick(2000);
    expect(await run).toBeInstanceOf(StalledError);
  });

  it("the user's Stop passes through as before (not a stall)", async () => {
    vi.useFakeTimers();
    const clock = fakeClock(), user = new AbortController(), seen: { signal?: AbortSignal } = {};
    const run = drain(stallGuard(silentAfter(['x'], seen), user.signal, { clock }), []).then(() => 'ended', (e) => e);
    await clock.tick(1000);
    user.abort();
    const e = await run;
    expect(e).not.toBeInstanceOf(StalledError);
    expect(seen.signal?.aborted).toBe(true);
  });

  it('a stream that ignores its signal still ends at the limit', async () => {
    vi.useFakeTimers();
    const clock = fakeClock();
    const deaf = () => (async function* () { yield 'x'; await new Promise(() => {}); })();
    const run = drain(stallGuard(deaf, undefined, { clock }), []).then(() => 'ended', (e) => e);
    await clock.tick(STALL_MS + 1);
    expect(await run).toBeInstanceOf(StalledError);
  });

  it('a connection that broke mid-answer is said in plain words, not in the code\'s own words', () => {
    const m = { id: 'm' };
    expect(plainLimitError('answer stream was cut off', undefined, m)).toBe(CUT_OFF_TEXT);
    expect(plainLimitError('answer stream was cut off (no sealed end from the enclave)', 502, m)).toBe(CUT_OFF_TEXT);
    expect(plainLimitError('ohttp: truncated chunked response', undefined, m)).toBe(CUT_OFF_TEXT);
    expect(plainLimitError('something else', 500, m)).toBe('something else');
    expect(plainNetError(new Error('ohttp: truncated chunked response'))).toBe(NO_CONNECTION_TEXT);
    expect(plainNetError(new Error('ohttp: malformed key config'))).toBe('ohttp: malformed key config');
  });

  it('a Shielded answer whose connection goes silent keeps its words and says why it stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const model: Model = { id: 'shielded/x', name: 'X', provider: 'p', credits: 3, context: 1000, maxOutput: 100 };
    const cfg = { models: [], shielded: { models: [model] } } as unknown as Config;
    const at = '2026-12-22T00:00:00.000Z';
    const chat: Chat = { id: 'ab', title: 'New chat', model: model.id, createdAt: at, updatedAt: at, ttl: null, messages: [{ role: 'user', content: 'hi', at }] };
    let sig: AbortSignal | undefined;
    setShieldedTransport(async function* (_c, a) {
      sig = a.signal;
      yield { delta: 'Hello the' };
      await new Promise((_, rej) => a.signal!.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), { once: true }));
    });
    const p = runShielded(cfg, chat, model, { onVerified() {}, onDelta() {} });
    let done = false; void p.finally(() => (done = true));
    for (let i = 0; i < 20 && !done; i++) await vi.advanceTimersByTimeAsync(10_000);
    const m = await p;
    expect(sig?.aborted).toBe(true);
    expect(m.content).toBe('Hello the');
    expect(m.error).toBe(STALLED_TEXT);
    expect(m.stopped).toBeUndefined();
  });
});
