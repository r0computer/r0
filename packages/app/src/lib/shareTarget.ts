// NIGHT-1u: "Share → r0" on a phone. The installed app (Android, and other systems that support Web Share Target)
// is offered in the system share sheet for text, links, pictures and documents. The share is posted to /share-target;
// the service worker takes it there, so it never reaches r0's server (nothing in an address, nothing in a log), keeps
// it in memory, and sends the app to /?share=1. The app asks the worker for it once, fills the message box and attaches
// the files. Nothing is sent until the user sends it. The worker forgets it when the app takes it, or after 5 minutes.

export interface Shared { title?: string; text?: string; url?: string; files: File[] }
export const SHARE_PARAM = 'share';
export const SHARE_LOST = 'The shared item did not reach r0 (the phone ended the app in between). Share it again.';

/** One message-box text from a share: title, text and link, each once (apps often repeat the link in the text). */
export function sharedText(s: Pick<Shared, 'title' | 'text' | 'url'>): string {
  const parts: string[] = [];
  for (const p of [s.title, s.text, s.url]) {
    const t = (p ?? '').trim();
    if (t && !parts.some((q) => q.includes(t))) parts.push(t);
  }
  return parts.join('\n');
}

let pending: Promise<Shared | 'lost' | undefined> | undefined;
/** Called once at start: if this load came from a share, asks the worker for it and takes ?share=1 out of the address. */
export function takeShare(loc: Location = location, sw: ServiceWorkerContainer | undefined = (globalThis.navigator as any)?.serviceWorker): void {
  const q = new URLSearchParams(loc.search);
  if (!q.has(SHARE_PARAM)) return;
  q.delete(SHARE_PARAM);
  try { history.replaceState(history.state, '', loc.pathname + (q.toString() ? "?" + q.toString() : "") + loc.hash); } catch { /* fine */ }
  pending = ask(sw);
}
async function ask(sw: ServiceWorkerContainer | undefined): Promise<Shared | 'lost' | undefined> {
  if (!sw) return 'lost';
  const reg = await Promise.race([sw.ready, new Promise<undefined>((r) => setTimeout(() => r(undefined), 5000))]);
  const worker = sw.controller ?? reg?.active;
  if (!worker) return 'lost';
  return new Promise((done) => {
    const ch = new MessageChannel(), t = setTimeout(() => done('lost'), 5000);
    ch.port1.onmessage = (e) => { clearTimeout(t); const s = e.data; done(s && (s.text || s.title || s.url || s.files?.length) ? { title: s.title, text: s.text, url: s.url, files: [...(s.files ?? [])] } : 'lost'); };
    worker.postMessage({ type: 'r0-take-share' }, [ch.port2]);
  });
}
/** The share this load came with (once), 'lost' when it could not be had, or undefined. */
export function sharedNow(): Promise<Shared | 'lost' | undefined> { const p = pending ?? Promise.resolve(undefined); pending = undefined; return p; }
/** Tests only. */
export function _setShared(p: Promise<Shared | 'lost' | undefined> | undefined): void { pending = p; }
