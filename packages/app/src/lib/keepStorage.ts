// U-keepstorage: browsers may delete a site's storage when the device runs low on space. The vault is the only copy of
// the chats, so r0 asks the browser to keep it. Nothing is sent anywhere.
export type Kept = 'kept' | 'may-go' | 'unknown';
const store = () => (globalThis as any).navigator?.storage as StorageManager | undefined;
export async function keptState(): Promise<Kept> {
  try { const s = store(); return s?.persisted ? ((await s.persisted()) ? 'kept' : 'may-go') : 'unknown'; } catch { return 'unknown'; }
}
export async function askToKeep(): Promise<Kept> {
  try { await store()?.persist?.(); } catch { /* not supported */ }
  return keptState();
}
/** Firefox shows a permission prompt, so there r0 asks only from Settings; the others decide on their own. */
export const promptsUser = (ua: string) => /Firefox\//.test(ua);
/** Safari (not on the Home Screen) also deletes the storage of sites that were not opened for a while. */
export const deletesUnused = (ua: string, standalone: boolean) => !standalone && /AppleWebKit/.test(ua) && !/Chrome\/|Chromium\/|Android/.test(ua);
let asked = false;
/** Once per page, after a chat was stored. */
export async function keepQuietly(): Promise<void> {
  if (asked || promptsUser(navigator.userAgent)) return;
  asked = true;
  if ((await keptState()) === 'may-go') await askToKeep();
}
