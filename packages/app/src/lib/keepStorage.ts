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

// NIGHT-1s: Safari on an iPhone or iPad deletes a site's storage after seven days of Safari use without a visit, and the
// vault is the only copy of the chats. r0 said so only in Settings, as "adding r0 to your Home Screen avoids that",
// without how. Now the chat shows it once, after the first chat is stored, until dismissed; never on the Home Screen.
export const HOME_TIP_KEY = 'r0-home-tip';
export const HOW_HOME = 'tap Share, then Add to Home Screen';
/** iPhone or iPad Safari, not opened from the Home Screen. iPadOS says "Macintosh", so a touch screen decides there. */
export function homeTipFor(ua: string, standalone: boolean, touchPoints: number): 'iPhone' | 'iPad' | undefined {
  if (!deletesUnused(ua, standalone) || /CriOS|FxiOS|EdgiOS/.test(ua)) return undefined; // other iOS browsers cannot add to the Home Screen the same way
  if (/iPhone|iPod/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return 'iPad';
  return undefined;
}
export const homeTipText = (d: 'iPhone' | 'iPad') => `Safari deletes r0's data on this ${d} after seven days of Safari use without opening r0, and your history exists only here. To keep it, add r0 to your Home Screen: ${HOW_HOME}.`;
export function homeTipDismissed(): boolean { try { return localStorage.getItem(HOME_TIP_KEY) === 'dismissed'; } catch { return true; } }
export function dismissHomeTip(): void { try { localStorage.setItem(HOME_TIP_KEY, 'dismissed'); } catch { /* storage blocked */ } }
