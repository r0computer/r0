// A lost connection reaches the code as the browser's own words: "Failed to fetch" (Chromium), "Load failed" (Safari),
// "NetworkError when attempting to fetch resource." (Firefox). Self-audit 2026-12-23: check rows and the first screen
// showed them as they were; these give one plain sentence instead.
export const NO_CONNECTION = /^(failed to fetch|load failed|networkerror\b.*|network error)\.?$/i;
export const NO_CONNECTION_TEXT = 'r0 could not be reached. Check your connection and try again.';
/** The error as a sentence: the plain one for a lost connection, any other text unchanged. */
export function plainNetError(e: unknown): string {
  const m = String((e as any)?.message ?? e ?? '').trim();
  return NO_CONNECTION.test(m) ? NO_CONNECTION_TEXT : m || 'failed';
}
