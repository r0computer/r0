// Panic wipe: removes everything r0 keeps on this device, at once. Chats, credits, receipts, the vault key, folders,
// the offline app cache, the service worker and r0's local settings. r0's servers keep no readable chats; if sync is on,
// panic also asks r0 to delete the encrypted synced copy (review 97c). The local wipe does not wait for that request
// (review 98a): it starts at once, and the screen afterwards says whether r0 confirmed the deletion within a few seconds.
// What it cannot remove: the browser's own history entry for app.r0.computer, and anything the OS or browser keeps.
// SA-wipedisk: the vault's shred file goes first (vault.destroy), so what the browser's database files keep after the
// deletion cannot be decrypted.
import { dropAll } from './unfinished.ts';
import * as vault from './vault.ts';
import { dropSearchCache } from './chats.ts';
import * as sync from './sync.ts';
import type { Config } from './api.ts';

export const PANIC_SYNC_WAIT_MS = 4000;
/** Deletes the synced copy on r0's server, if sync is on. 'none' when it is off or the vault is locked. */
async function syncCode(cfg: Config | undefined): Promise<string | undefined> {
  try { if (cfg && vault.isUnlocked()) return (await sync.info())?.code; } catch { /* locked */ }
  return undefined;
}
// Review 106: a push already on its way (from this tab or another) could make the mailbox again after the delete.
// So: wait briefly for this tab's round to end, delete, then delete once more a moment later. Both must succeed
// within `wait` for the screen to say the synced copy was deleted.
export const PANIC_SECOND_DELETE_MS = 1500;
function dropSynced(cfg: Config, code: string, wait: number): Promise<'deleted' | 'failed'> {
  const del = (async () => {
    await sync.settled(Math.min(1000, wait / 4));
    await sync.deleteRemote(cfg, code, false);
    await new Promise((r) => setTimeout(r, Math.min(PANIC_SECOND_DELETE_MS, wait / 3)));
    await sync.deleteRemote(cfg, code, false);
  })().then(() => 'deleted' as const, () => 'failed' as const);
  return Promise.race([del, new Promise<'failed'>((r) => setTimeout(() => r('failed'), wait))]);
}

export const R0_STORAGE_PREFIX = 'r0-';

// Review 105a: other open r0 tabs are told at once, lock their vault, stop syncing and show the erased screen.
const PANIC_CHANNEL = 'r0-panic';
const TAB = Math.random().toString(36).slice(2); // a channel also delivers to this tab's own listener: skip that
function channel(): BroadcastChannel | undefined { try { return new BroadcastChannel(PANIC_CHANNEL); } catch { return undefined; } }
/** Runs `onPanic` when another tab of this browser starts a panic wipe. Returns a function that stops listening. */
export function listenForPanic(onPanic: () => void): () => void {
  const c = channel();
  // Review 106: this tab also clears r0's settings itself, now and once more a moment later, so nothing it was still
  // doing (a config fetch, a key log check) writes them back after the other tab removed them.
  if (c) c.onmessage = (e) => { if (e.data?.t === 'panic' && e.data.from !== TAB) erasedHere(onPanic); };
  return () => c?.close();
}

function clearSettings() {
  for (const s of [globalThis.localStorage, globalThis.sessionStorage]) {
    try { for (const k of Object.keys(s)) if (k.startsWith(R0_STORAGE_PREFIX)) s.removeItem(k); } catch { /* storage blocked */ }
  }
}

/** Item 107: a tab that was frozen or in the back-forward cache may have missed the panic message. When it is shown
 *  again it checks that its vault still exists; if not, it treats it as a panic elsewhere. `hadVault`: this tab had
 *  a vault (unlocked or locked), so a missing one means it was erased. */
export async function checkOnResume(hadVault: boolean, onErased: () => void): Promise<boolean> {
  if (!hadVault || wiping || (await vault.stillThere()) || wiping) return false; // review 110: not during this tab's own wipe
  erasedHere(onErased);
  return true;
}
/** Another tab erased the vault: stop, lock, clear r0's settings (now and once more a moment later, so nothing this
 *  tab was still doing writes them back), then show the erased screen. */
export function erasedHere(onErased: () => void) {
  sync.halt(); dropSearchCache(); dropAll(); vault.erasedElsewhere(); clearSettings(); setTimeout(clearSettings, 2000); onErased();
}
let wiping = false;

export async function panicWipe(cfg?: Config, wait = PANIC_SYNC_WAIT_MS): Promise<{ removed: string[]; syncLeft?: boolean; dbBlocked?: boolean; shredLeft?: boolean }> {
  const removed: string[] = [];
  wiping = true;
  try { return await wipe(cfg, wait, removed); } finally { wiping = false; }
}
async function wipe(cfg: Config | undefined, wait: number, removed: string[]): Promise<{ removed: string[]; syncLeft?: boolean; dbBlocked?: boolean; shredLeft?: boolean }> {
  const code = await syncCode(cfg); // one read of the vault, before it is erased
  sync.halt();
  try { const c = channel(); c?.postMessage({ t: 'panic', from: TAB }); c?.close(); } catch { /* no other tabs */ }
  const remote = cfg && code ? dropSynced(cfg, code, wait) : undefined;
  dropSearchCache(); dropAll();
  const d = await vault.destroy(); removed.push('encrypted vault');
  clearSettings();
  removed.push('local settings');
  try { for (const k of await caches.keys()) await caches.delete(k); removed.push('offline cache'); } catch { /* no Cache API */ }
  try { for (const r of await navigator.serviceWorker?.getRegistrations?.() ?? []) await r.unregister(); removed.push('service worker'); } catch { /* none */ }
  const synced = remote ? await remote : 'none';
  if (synced === 'deleted') removed.splice(0, 0, 'synced copy');
  return { removed, ...(synced === 'failed' ? { syncLeft: true } : {}), ...(d?.blocked ? { dbBlocked: true } : {}), ...(d?.shredLeft ? { shredLeft: true } : {}) };
}
