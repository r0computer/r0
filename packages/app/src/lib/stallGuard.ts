// SA-netdrop (self-audit 2026-12-24): a phone that loses its connection mid-answer (Wi-Fi to mobile data, a tunnel, a
// lift) often gets no error at all: the browser keeps waiting on a socket that is gone, for many minutes, and the answer
// sits "typing" until the user presses Stop. This guard ends such a stream with a plain sentence.
//
// The limit is safe: app.r0.computer's proxy closes a response that sends nothing for 60 s, so a stream silent for
// longer than STALL_MS could not have finished anyway. Time while the page is hidden does not count (phones pause
// background tabs, and the data that arrived meanwhile is read only after the page is shown again): silence is counted
// from the later of the last event and the page showing again.
export const STALL_MS = 75_000;
export const STALLED_TEXT = 'The connection stopped sending for over a minute, so r0 stopped waiting. Check your connection and try again.';

export class StalledError extends Error {
  readonly code = 'stalled';
  constructor() { super(STALLED_TEXT); }
}

type Clock = { now(): number; hidden(): boolean; onShown(f: () => void): () => void };
const doc = (globalThis as any).document as Document | undefined;
const realClock: Clock = {
  now: () => Date.now(),
  hidden: () => doc?.visibilityState === 'hidden',
  onShown: (f) => {
    if (!doc) return () => {};
    const h = () => { if (doc.visibilityState === 'visible') f(); };
    doc.addEventListener('visibilitychange', h);
    return () => doc.removeEventListener('visibilitychange', h);
  },
};

/** Runs `make` with a signal that also ends when the stream is silent too long; yields its events unchanged. Throws
 *  StalledError on a stall. The user's own Stop (`user`) passes through as before. */
export async function* stallGuard<T>(make: (signal: AbortSignal) => AsyncIterable<T>, user?: AbortSignal, o: { ms?: number; clock?: Clock } = {}): AsyncGenerator<T> {
  const ms = o.ms ?? STALL_MS, clock = o.clock ?? realClock;
  const ctl = new AbortController();
  const fromUser = () => ctl.abort(user?.reason);
  if (user?.aborted) ctl.abort(user.reason); else user?.addEventListener('abort', fromUser, { once: true });
  let last = clock.now(), shownAt = clock.hidden() ? Infinity : clock.now(), timer: ReturnType<typeof setTimeout> | undefined;
  let stalled = false, fire: () => void = () => {};
  const tripped = new Promise<never>((_, rej) => { fire = () => rej(new StalledError()); });
  tripped.catch(() => {}); // handled where it is raced
  const arm = (wait: number) => { clearTimeout(timer); timer = setTimeout(check, Math.max(0, wait)); };
  const check = () => {
    if (stalled || ctl.signal.aborted) return;
    const n = clock.now();
    if (clock.hidden()) { shownAt = Infinity; return arm(Math.min(ms, 5_000)); }
    if (shownAt === Infinity) shownAt = n;
    const quiet = n - Math.max(last, shownAt);
    if (quiet < ms) return arm(ms - quiet);
    stalled = true;
    ctl.abort(new StalledError());
    fire();
  };
  const offShown = clock.onShown(() => { if (shownAt === Infinity) shownAt = clock.now(); });
  arm(ms);
  const it = make(ctl.signal)[Symbol.asyncIterator]();
  let finished = false;
  try {
    for (;;) {
      let r: IteratorResult<T>;
      try { r = await Promise.race([it.next(), tripped]); }
      catch (e) { if (stalled) throw new StalledError(); throw e; }
      if (r.done) { finished = true; break; }
      last = clock.now();
      if (!clock.hidden() && shownAt === Infinity) shownAt = last;
      arm(ms);
      yield r.value;
    }
    if (stalled) throw new StalledError();
  } finally {
    clearTimeout(timer);
    offShown();
    user?.removeEventListener('abort', fromUser);
    // A stream left early (a stall, the caller stopped reading) is closed; not awaited, a dead socket may never answer.
    if (!finished) void Promise.resolve(it.return?.()).catch(() => {});
  }
}
