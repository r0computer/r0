// U-offline: whether this device is offline. The browser's own flag can be wrong (some virtual network cards), so "offline"
// is confirmed with one request for r0's public configuration; "online" is believed at once and costs nothing.
import { API } from './api.ts';

export const OFFLINE_NOTE = 'You are offline, so nothing was sent. Your text stays in the box.';
export const OFFLINE_NOW = 'You are offline, so nothing was sent.';
export async function offlineNow(get: typeof fetch = fetch, flag: boolean = navigator.onLine, wait = 3000): Promise<boolean> {
  if (flag !== false) return false;
  try { await get(API + '/config', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(wait) }); return false; } catch { return true; } // any answer at all means there is a connection
}
