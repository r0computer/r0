// NIGHT-1t: a phone dims and locks its screen after 30 s to a few minutes without a touch. A long answer (thinking
// models, a long text) often takes longer than that, and a locked phone suspends the page: the stream stops, and the
// user comes back to a cut answer. While an answer comes in, the screen stays on (Screen Wake Lock, Safari 16.4+,
// Chrome); the lock ends with the answer. The browser drops it when the page is hidden, so it is taken again when the
// page comes back while the answer is still coming. Where there is no Wake Lock, or it is refused (low battery,
// a policy), nothing changes.

type Sentinel = { release(): Promise<void>; released?: boolean };
type Nav = { wakeLock?: { request(type: 'screen'): Promise<Sentinel> } };
type Doc = { visibilityState: string; addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void };

/** Keeps the screen on until the returned function is called. */
export function keepAwake(nav: Nav | undefined = globalThis.navigator as any, doc: Doc | undefined = globalThis.document as any): () => void {
  const wl = nav?.wakeLock;
  if (!wl || typeof wl.request !== 'function') return () => {};
  let held: Sentinel | undefined, done = false, asking = false;
  const take = () => {
    if (done || asking || (held && !held.released) || (doc && doc.visibilityState !== 'visible')) return;
    asking = true;
    wl.request('screen').then((s) => { asking = false; if (done) void s.release().catch(() => {}); else held = s; }, () => { asking = false; });
  };
  const onVis = () => { if (doc?.visibilityState === 'visible') take(); };
  doc?.addEventListener('visibilitychange', onVis);
  take();
  return () => {
    if (done) return; done = true;
    doc?.removeEventListener('visibilitychange', onVis);
    if (held && !held.released) void held.release().catch(() => {});
    held = undefined;
  };
}
