// NIGHT-48c: a connection that goes silent (Wi-Fi to mobile data, a laptop lid, a tunnel, a proxy that drops packets
// without a reset) gives a program no error at all: Node's fetch waits about five minutes for headers and again for
// each body chunk, and r0 code sat at its spinner with no word. This wraps the fetch the SDK client uses so that a
// request whose headers, or whose next body chunk, do not come within STALL_MS ends with one plain sentence.
//
// The limit is safe: r0's production proxy closes a response that sends nothing for 60 s (the app's stallGuard uses the
// same 75 s), and a streamed answer sends events while the model writes. The clock runs only while the caller is
// waiting for the next chunk, so a program that reads a body late is never cut by its own slowness.
//
// NIGHT-51c: a program stopped with Ctrl+Z (or a laptop that slept with Node's clock running) found its timer long due on
// return, and Node runs due timers before it reads the sockets, so the answer that had arrived meanwhile was thrown away
// with the stall sentence. When the limit is reached the clock now gives the connection CONFIRM_MS more to deliver what
// is already there; only a connection that still sends nothing is stopped.
export const STALL_MS = 75_000;
export const CONFIRM_MS = 1_000;
export const STALLED_TEXT = 'The connection to r0 sent nothing for 75 seconds, so r0 stopped waiting. Check the internet connection of this computer and try again';

export class StalledError extends Error {
  readonly code = 'stalled';
  constructor(ms = STALL_MS) { super(ms === STALL_MS ? STALLED_TEXT : STALLED_TEXT.replace('75 seconds', `${Math.max(1, Math.round(ms / 1000))} seconds`)); this.name = 'StalledError'; }
}

export function stallFetch(f: typeof fetch, ms = STALL_MS): typeof fetch {
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const ctl = new AbortController();
    const user = init.signal ?? (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
    const onUser = () => ctl.abort(user!.reason);
    if (user?.aborted) ctl.abort(user.reason); else user?.addEventListener('abort', onUser, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined, stalled = false;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { timer = setTimeout(() => { stalled = true; ctl.abort(new StalledError(ms)); }, CONFIRM_MS); (timer as any).unref?.(); }, ms);
      (timer as any).unref?.();
    };
    const rest = () => clearTimeout(timer);
    const done = () => { rest(); user?.removeEventListener('abort', onUser); };
    const why = (e: unknown) => (stalled && !user?.aborted ? new StalledError(ms) : e);
    arm();
    let res: Response;
    try { res = await f(input, { ...init, signal: ctl.signal }); } catch (e) { done(); throw why(e); }
    rest();
    if (!res.body) { done(); return res; }
    const reader = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        arm();
        try {
          const r = await reader.read();
          rest();
          if (r.done) { done(); c.close(); } else c.enqueue(r.value);
        } catch (e) { done(); c.error(why(e)); }
      },
      cancel(r) { done(); return reader.cancel(r); },
    }, { highWaterMark: 0 });
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  }) as typeof fetch;
}
