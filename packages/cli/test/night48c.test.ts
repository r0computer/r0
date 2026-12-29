// NIGHT-48c: a silent connection (no bytes, no close) ends a request with one plain sentence instead of a wait of minutes.
import { describe, it, expect } from 'vitest';
import { stallFetch, StalledError, STALLED_TEXT, STALL_MS } from '../src/stallFetch.ts';
import { plainError } from '../src/agent.ts';

/** A fetch whose response never comes, or whose body sends `first` and then nothing; both end only on their signal. */
function silent(first?: string): typeof fetch {
  return (async (_i: any, init: RequestInit = {}) => {
    const sig = init.signal!;
    const gone = new Promise<never>((_, no) => { const f = () => no(sig.reason); if (sig.aborted) f(); else sig.addEventListener('abort', f, { once: true }); });
    gone.catch(() => {});
    if (first === undefined) return gone;
    let sent = false;
    return new Response(new ReadableStream<Uint8Array>({ async pull(c) { if (!sent) { sent = true; c.enqueue(new TextEncoder().encode(first)); return; } await gone; } }), { status: 200 });
  }) as typeof fetch;
}

describe('NIGHT-48c stallFetch', () => {
  it('ends a request whose answer never starts', async () => {
    const t0 = Date.now();
    const e = await stallFetch(silent(), 120)('http://x/').catch((x) => x);
    expect(e).toBeInstanceOf(StalledError); expect(e.code).toBe('stalled');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(110); expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('ends a body that stops in the middle, and keeps what came', async () => {
    const r = await stallFetch(silent('data: {"a":1}\n\n'), 120)('http://x/');
    const rd = r.body!.getReader();
    expect(new TextDecoder().decode((await rd.read()).value)).toContain('"a":1');
    const e = await rd.read().catch((x) => x);
    expect(e).toBeInstanceOf(StalledError);
    expect(plainError(e)).toBe(e.message);
  });
  it('a reader that is slow itself is never cut', async () => {
    const chunks = ['one', 'two', 'three'];
    const f = (async () => new Response(new ReadableStream<Uint8Array>({ pull(c) { const x = chunks.shift(); if (x) c.enqueue(new TextEncoder().encode(x)); else c.close(); } }), { status: 200 })) as typeof fetch;
    const r = await stallFetch(f, 60)('http://x/');
    await new Promise((ok) => setTimeout(ok, 200)); // the caller takes its time before reading
    const rd = r.body!.getReader(); let got = '';
    for (;;) { const x = await rd.read(); if (x.done) break; got += new TextDecoder().decode(x.value); await new Promise((ok) => setTimeout(ok, 120)); }
    expect(got).toBe('onetwothree');
  });
  it("the caller's own stop stays the caller's stop", async () => {
    const ac = new AbortController(), why = new Error('mine');
    const p = stallFetch(silent(), 5_000)('http://x/', { signal: ac.signal }).catch((x) => x);
    ac.abort(why);
    expect(await p).toBe(why);
  });
  it('says what happened and what to do, in words, without claiming nothing was sent', () => {
    expect(STALL_MS).toBe(75_000);
    expect(new StalledError().message).toBe(STALLED_TEXT);
    expect(STALLED_TEXT).toMatch(/sent nothing for 75 seconds/); expect(STALLED_TEXT).toMatch(/Check the internet connection/);
    expect(STALLED_TEXT).not.toMatch(/not sent|nothing was sent/i);
    expect(new StalledError(2_000).message).toMatch(/for 2 seconds/);
  });
});
