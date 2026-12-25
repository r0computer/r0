// Copied chat text (item 115, review 116). Once copied, an answer is on the system clipboard, outside r0's
// protection: other apps, clipboard history and clipboard sync can read it. With the opt-in setting, r0 overwrites its
// copied text after one minute when it has good reason to think the clipboard still holds it:
//  - if the browser already lets r0 read the clipboard (never prompted for): only when it still holds r0's text;
//  - otherwise: only if the tab kept focus the whole minute and nothing was copied, cut or right-clicked in the page.
//    Something written to the clipboard from outside the page while the tab keeps focus (clipboard sync from another
//    device, a clipboard manager, a screenshot tool) cannot be seen; it may be overwritten. The docs say so.
//  - if the tab lost focus: on return within ten minutes, only by reading as above; without read access it is kept.
// r0 keeps only a SHA-256 hash of what it copied, never the text, and forgets it after ten minutes, at lock and at
// panic. Clearing writes an empty string; it cannot remove what clipboard history or sync already keep.
import { stripInvisible } from './hiddenText.ts';
import { ownMutation } from './pageWatch.ts';

const KEY = 'r0-clipclear';
export const CLEAR_MS = 60_000;
export const RETURN_MS = 10 * 60_000;
export function clipClearOn(): boolean { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }
export function setClipClearOn(on: boolean): void { try { on ? localStorage.setItem(KEY, '1') : localStorage.removeItem(KEY); } catch { /* storage blocked */ } }

export interface ClipEnv {
  write(t: string): Promise<void>;
  read?(): Promise<string>;
  readAllowed(): Promise<boolean>;
  hasFocus(): boolean;
  now(): number;
  later(fn: () => void, ms: number): unknown;
  on(ev: 'copy' | 'cut' | 'contextmenu' | 'blur' | 'focus', fn: () => void): void;
  /** Fingerprint of copied text (default SHA-256 with WebCrypto). Tests pass a synchronous one: WebCrypto runs off the
   *  main thread, so a fake clock cannot know when it is done. */
  hash?(t: string): Promise<string>;
}

export type ClearResult = 'cleared' | 'kept-other-copy' | 'kept-unknown' | 'kept-expired' | 'failed' | 'replaced' | 'dropped';

async function sha256(t: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

interface Pending { gen: number; hash: string; at: number; blurred: boolean; done: boolean }

export class ClipClearer {
  private gen = 0;
  private pending?: Pending;
  results: ClearResult[] = [];
  private listeners = new Set<(r: ClearResult) => void>();
  constructor(private env: ClipEnv, private enabled: () => boolean = clipClearOn) {
    for (const ev of ['copy', 'cut', 'contextmenu'] as const) env.on(ev, () => this.finish('kept-other-copy'));
    env.on('blur', () => { if (this.pending) this.pending.blurred = true; });
    env.on('focus', () => { void this.onFocus(); });
  }
  onResult(f: (r: ClearResult) => void): () => void { this.listeners.add(f); return () => this.listeners.delete(f); }
  /** Copy chat text; schedules the clear when the setting is on. */
  async copy(text: string): Promise<boolean> {
    try { await this.env.write(text); } catch { return false; }
    if (this.pending) this.finish('replaced');
    if (!this.enabled()) return true;
    const g = ++this.gen;
    const p: Pending = { gen: g, hash: '', at: this.env.now(), blurred: !this.env.hasFocus(), done: false };
    this.pending = p;
    p.hash = await (this.env.hash ?? sha256)(text);
    this.env.later(() => { void this.onTimer(g); }, CLEAR_MS);
    this.env.later(() => { if (this.pending?.gen === g) this.finish('kept-expired'); }, RETURN_MS);
    return true;
  }
  private finish(r: ClearResult): void {
    const p = this.pending;
    this.pending = undefined;
    if (p && !p.done) { p.done = true; this.results.push(r); for (const f of this.listeners) f(r); }
  }
  private async clear(p: Pending): Promise<void> {
    if (this.pending !== p || p.done) return;
    try { await this.env.write(''); this.finish('cleared'); } catch { this.finish('failed'); }
  }
  /** Decide now: by reading when allowed, else by focus and page events. */
  private async decide(p: Pending, allowFocusRule: boolean): Promise<void> {
    if (this.env.now() - p.at > RETURN_MS) return this.finish('kept-expired');
    let canRead = false;
    try { canRead = !!this.env.read && await this.env.readAllowed(); } catch { canRead = false; }
    if (canRead) {
      let same = false;
      try { same = (await (this.env.hash ?? sha256)(await this.env.read!())) === p.hash; } catch { same = false; }
      if (this.pending !== p || p.done) return;
      return same ? this.clear(p) : this.finish('kept-unknown');
    }
    if (allowFocusRule && !p.blurred && this.env.hasFocus()) return this.clear(p);
    if (this.pending === p) this.finish('kept-unknown');
  }
  private async onTimer(g: number): Promise<void> {
    const p = this.pending;
    if (!p || p.gen !== g || p.done) return;
    if (!p.blurred && this.env.hasFocus()) return this.decide(p, true);
    if (this.env.hasFocus()) return this.decide(p, false); // back in front already: read, or keep
    // still away: onFocus decides when the user comes back
  }
  private async onFocus(): Promise<void> {
    const p = this.pending;
    if (!p || p.done) return;
    if (this.env.now() - p.at < CLEAR_MS) return; // the timer will run, and the blur is remembered
    return this.decide(p, false);
  }
  /** Lock: forget what was copied. Panic (clearNow): decide at once with the same rules, then forget. */
  async dispose(clearNow = false): Promise<void> {
    const p = this.pending;
    if (!p || p.done) return;
    if (clearNow) { await this.decide(p, true); if (this.pending === p) this.finish('dropped'); }
    else this.finish('dropped');
  }
}

/** NIGHT-1m: copying in browsers without the clipboard API, or where it refuses (the in-app browsers of social and
 *  messaging apps, where shared r0 links open): the older way, a selected hidden field and the copy command, inside the
 *  same tap. r0's own change, so the page watch does not count it. */
export function legacyCopy(text: string): boolean {
  const d = (globalThis as any).document as Document | undefined;
  if (!d?.body || typeof d.execCommand !== 'function') return false;
  return ownMutation(() => {
    const ta = d.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.setAttribute('aria-hidden', 'true');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
    const keep = d.activeElement as HTMLElement | null;
    d.body.appendChild(ta);
    let ok = false;
    try { ta.select(); ta.setSelectionRange(0, text.length); ok = d.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    try { keep?.focus?.({ preventScroll: true }); } catch { /* gone */ }
    return ok;
  });
}
/** The clipboard API first; the older way when it is missing or refuses. Tells the app when both fail. */
export async function writeClip(text: string): Promise<void> {
  const nav = globalThis.navigator as Navigator | undefined;
  if (!nav?.clipboard?.writeText) { if (legacyCopy(text)) return; copyFailed(); throw new Error('copy blocked'); }
  try { await nav.clipboard.writeText(text); }
  catch (e) { if (legacyCopy(text)) return; copyFailed(); throw e; }
}
const failSubs = new Set<() => void>();
function copyFailed(): void { for (const f of failSubs) f(); }
export function onCopyFailed(f: () => void): () => void { failSubs.add(f); return () => failSubs.delete(f); }
export const COPY_BLOCKED = 'This browser did not let r0 copy. Press and hold the text to copy it, or open r0 in your phone\'s own browser.';

/** The browser's clipboard, focus and events. */
export function browserClipEnv(): ClipEnv {
  const nav = globalThis.navigator as Navigator | undefined;
  return {
    // the clear (an empty string, later, outside any tap) uses the clipboard API only and never shows the copy note
    write: (t) => t === '' ? (nav?.clipboard?.writeText ? nav.clipboard.writeText('') : Promise.reject(new Error('no clipboard API'))) : writeClip(t),
    read: nav?.clipboard?.readText ? () => nav.clipboard.readText() : undefined,
    readAllowed: async () => { try { return (await nav!.permissions.query({ name: 'clipboard-read' as PermissionName })).state === 'granted'; } catch { return false; } },
    hasFocus: () => (globalThis as any).document?.hasFocus?.() ?? false,
    now: () => Date.now(),
    later: (fn, ms) => setTimeout(fn, ms),
    on: (ev, fn) => {
      // copy/cut/contextmenu anywhere in the page (capture, so nothing in the app can stop them); blur/focus of the window only
      if (ev === 'blur' || ev === 'focus') globalThis.addEventListener?.(ev, (e) => { if (e.target === globalThis) fn(); });
      else (globalThis as any).document?.addEventListener?.(ev, fn, true);
    },
  };
}

let shared: ClipClearer | undefined;
const resultSubs = new Set<(r: ClearResult) => void>();
/** Item 136: copied chat text never carries invisible Unicode (tag characters and the like): a hidden payload in an
 *  answer would otherwise travel, unseen, into whatever the text is pasted into. */
export function copyChatText(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined') return Promise.resolve(false); // NIGHT-1m: no clipboard API: the older way (writeClip)
  text = stripInvisible(text).clean;
  if (!shared) { shared = new ClipClearer(browserClipEnv()); shared.onResult((r) => { for (const f of resultSubs) f(r); }); }
  return shared.copy(text);
}
export function onClipResult(f: (r: ClearResult) => void): () => void { resultSubs.add(f); return () => resultSubs.delete(f); }
/** Lock and wipe: forget the copied hash; at panic also clear by the usual rules (best effort). */
export function disposeClip(clearNow = false): Promise<void> { return shared ? shared.dispose(clearNow) : Promise.resolve(); }
export const COPY_NOTE = 'Copied. The clipboard is outside r0\'s protection: other apps, clipboard history and clipboard sync can read it.';
