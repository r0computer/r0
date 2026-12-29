// A lost connection reaches the code as the browser's own words: "Failed to fetch" (Chromium), "Load failed" (Safari),
// "NetworkError when attempting to fetch resource." (Firefox). Self-audit 2026-12-23: check rows and the first screen
// showed them as they were; these give one plain sentence instead.
export const NO_CONNECTION = /^(failed to fetch|load failed|networkerror\b.*|network error)\.?$/i;
export const NO_CONNECTION_TEXT = 'r0 could not be reached. Check your connection and try again.';
/** The error as a sentence: the plain one for a lost connection, any other text unchanged. */
export function plainNetError(e: unknown): string {
  const m = String((e as any)?.message ?? e ?? '').trim();
  // SA-netdrop: a reply cut short on the way (the relay's own words) is a lost connection too
  return NO_CONNECTION.test(m) || /^ohttp: (truncated chunked response|response too short)$/.test(m) ? NO_CONNECTION_TEXT : m || 'failed';
}

// NIGHT-1k: a phone closes the connections of a page the user leaves (another app, the lock screen), and the open
// answer then fails as a lost connection. "Check your connection" is wrong advice there: the connection is fine, the
// phone closed it while the page was in the background. The page's hidden periods are noted here, so the send path can
// tell whether the page was hidden at any time since a request started.
export const IN_BACKGROUND_TEXT = 'The connection closed while r0 was in the background (phones close the connections of apps you leave).';
let hiddenSince: number | undefined;
let lastHiddenEnd = -Infinity;
const docRef = (globalThis as any).document as Document | undefined;
const nowMs = () => (globalThis.performance?.now?.() ?? Date.now());
function noteVisibility(): void {
  if (!docRef) return;
  if (docRef.visibilityState === 'hidden') hiddenSince ??= nowMs();
  else if (hiddenSince !== undefined) { lastHiddenEnd = nowMs(); hiddenSince = undefined; }
}
if (docRef) { noteVisibility(); docRef.addEventListener('visibilitychange', noteVisibility); globalThis.addEventListener?.('pagehide', () => { hiddenSince ??= nowMs(); }); globalThis.addEventListener?.('pageshow', noteVisibility); }
// NIGHT-51a: a phone may throw away a page it keeps in the background and load it again when the user comes back. The
// part of an answer that had arrived is written to the vault when the page is hidden, with this note; an answer that
// finishes after all replaces it.
export const PAGE_CLOSED_TEXT = 'r0 was closed or reloaded before this answer was complete (phones close apps left in the background).';
/** A time to pass to wasInBackground later (same clock). */
export const backgroundMark = (): number => nowMs();
/** True when the page is hidden now, or was hidden at any time after `mark`. */
export function wasInBackground(mark: number): boolean {
  noteVisibility();
  return hiddenSince !== undefined || lastHiddenEnd >= mark;
}
/** For tests: set the record as the visibility events would. */
export function _setBackgroundForTest(s: { hiddenSince?: number; lastHiddenEnd?: number }): void { hiddenSince = s.hiddenSince; lastHiddenEnd = s.lastHiddenEnd ?? -Infinity; }
