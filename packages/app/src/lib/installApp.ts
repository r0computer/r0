// NIGHT-1y: r0 as an app on the home screen, from Settings. Chrome on Android offers installing only from its menu, and
// most people never find it there; but Share to r0 (NIGHT-1u) works only once r0 is installed, and an installed r0
// keeps its stored chats longer. Chrome hands the page a 'beforeinstallprompt' event when r0 can be installed; it is
// kept here (from the first module on, as it can come early) and Settings' Install button calls its prompt(). Nothing
// leaves the device; the browser shows its own install question. Safari has no such event: Settings says how instead.

type Prompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };
let saved: Prompt | undefined, installed = false;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

type Win = { addEventListener(t: string, f: (e: any) => void): void; matchMedia?(q: string): { matches: boolean }; navigator?: any };
/** Started once from main.tsx. */
export function watchInstall(w: Win | undefined = globalThis as any) {
  if (!w?.addEventListener) return;
  w.addEventListener('beforeinstallprompt', (e: Prompt) => { saved = e; tell(); });
  w.addEventListener('appinstalled', () => { saved = undefined; installed = true; tell(); });
}
export const onInstallChange = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** r0 already runs as an installed app (home screen icon, its own window). */
export function runsInstalled(w: Win | undefined = globalThis as any): boolean {
  try { return installed || !!w?.matchMedia?.('(display-mode: standalone)').matches || w?.navigator?.standalone === true; } catch { return installed; }
}
export type InstallState = 'installed' | 'can' | 'ios' | 'none';
export function installState(w: Win | undefined = globalThis as any): InstallState {
  if (runsInstalled(w)) return 'installed';
  if (saved) return 'can';
  const ua = String(w?.navigator?.userAgent ?? ''), touchMac = /Macintosh/.test(ua) && (w?.navigator?.maxTouchPoints ?? 0) > 1;
  return /iPhone|iPad|iPod/.test(ua) || touchMac ? 'ios' : 'none';
}
/** Asks the browser to show its install question. Returns the sentence to show. */
export async function installNow(): Promise<string> {
  const p = saved;
  if (!p) return 'This browser does not offer installing r0 right now. Use its menu (Install app, or Add to Home screen).';
  saved = undefined; // a prompt can be used once
  try { await p.prompt(); const c = await p.userChoice; tell(); return c.outcome === 'accepted' ? 'Installed. Open r0 from its icon from now on.' : 'Not installed. You can do it later from this setting or the browser menu.'; }
  catch { tell(); return 'The browser did not show its install question. Use its menu (Install app, or Add to Home screen).'; }
}
/** For tests. */
export function resetInstall() { saved = undefined; installed = false; subs.clear(); }
