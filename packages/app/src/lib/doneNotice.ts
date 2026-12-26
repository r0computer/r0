// NIGHT-1v: a phone user starts a long answer, switches to another app, and has to keep checking back. With this on
// (Settings, off by default, asks for notification permission when turned on), r0 shows a system notice when an
// answer ends while r0 is in the background: "Your answer is ready." or "The answer stopped.", never any of its text,
// so nothing of the conversation appears on a lock screen. Tapping it opens r0. Made on this device; no push service,
// no server: an answer that ends while the phone has stopped r0 in the background gives no notice.

export const DONE_KEY = 'r0-done-notice';
type Env = { ls?: Storage; doc?: { visibilityState: string }; N?: any; sw?: ServiceWorkerContainer };
const env = (): Env => ({ ls: globalThis.localStorage, doc: globalThis.document, N: (globalThis as any).Notification, sw: (globalThis.navigator as any)?.serviceWorker });

export const noticeSupported = (e: Env = env()) => typeof e.N === 'function' && typeof e.N.requestPermission === 'function';
export const noticeOn = (e: Env = env()) => { try { return e.ls?.getItem(DONE_KEY) === '1' && e.N?.permission === 'granted'; } catch { return false; } };

/** Turns it on (asks for permission) or off. Returns the sentence to show. */
export async function setNotice(on: boolean, e: Env = env()): Promise<string> {
  if (!on) { try { e.ls?.removeItem(DONE_KEY); } catch { /* none */ } return 'Off.'; }
  if (!noticeSupported(e)) return 'This browser cannot show notices. On an iPhone, add r0 to the Home Screen first, then turn this on there.';
  let p = e.N.permission;
  if (p !== 'granted') { try { p = await e.N.requestPermission(); } catch { p = 'denied'; } }
  if (p !== 'granted') return 'Notices are blocked for r0. Allow notifications for this site in the browser or system settings, then turn this on again.';
  try { e.ls?.setItem(DONE_KEY, '1'); } catch { /* none */ }
  return 'On. The notice says only that an answer is ready, never what it says.';
}

/** Called when an answer ends. Shows the notice only when it is on and r0 is not on screen. */
export async function answerEnded(ok: boolean, e: Env = env()): Promise<boolean> {
  if (!noticeOn(e) || e.doc?.visibilityState === 'visible') return false;
  const title = 'r0', opts = { body: ok ? 'Your answer is ready.' : 'The answer stopped. Open r0 to see why.', tag: 'r0-answer', icon: '/icons/icon-192.png' };
  try {
    const reg = await e.sw?.getRegistration?.();
    if (reg?.showNotification) { await reg.showNotification(title, opts); return true; } // Android needs the worker's
    new e.N(title, opts); return true;
  } catch { return false; }
}
