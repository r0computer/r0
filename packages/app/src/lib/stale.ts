// SA-staletab: a part of the app that loads on demand can fail in a tab opened before a deploy (the old build's files
// are gone from the server; the offline worker keeps the last few builds, but not forever). Tell that apart from a lost
// connection, so the notice says what helps.

/** Browsers word a failed dynamic import differently (Chromium, Firefox, Safari; Vite's preload helper). */
export function isLoadError(e: unknown): boolean {
  const m = String((e as any)?.message ?? e ?? '');
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Failed to load module script/i.test(m);
}

export const UPDATED = 'r0 was updated while this tab was open, and this part of the older version is no longer on the server. Reload to get the new version.';
export const OFFLINE = 'This part of the app could not be loaded. Check the connection and reload.';

/** After a failed load: reachable server means the file is gone (a new build), else the connection is the problem. */
export async function whyNotLoaded(): Promise<'updated' | 'offline'> {
  try {
    const r = await fetch('/build-manifest.json', { cache: 'no-store', credentials: 'omit' });
    return r.ok ? 'updated' : 'offline';
  } catch { return 'offline'; }
}
