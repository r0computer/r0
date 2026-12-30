// Everything r0 sends with its testnet key goes out one at a time: receipt batches, key log heads, the enclave registry
// and payments from passkey accounts. Two at once would take the same transaction number, so that one replaces the
// other. One queue for the whole process: the gateway looks for the chain again every few minutes and then has a new
// Chain object, while the old one may still be sending.
let last: Promise<unknown> = Promise.resolve();
export function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const run = () => (lockFile ? withFileLock(lockFile, fn) : fn());
  const p = last.then(run, run);
  last = p.catch(() => {});
  return p;
}

// Another process on this machine may send with the same key (R0_SEND_LOCK names the shared lock; set by server.ts):
// the queue then also takes a lock directory, so the two never pick the same transaction number. A lock older than
// STALE_MS belongs to a process that died while sending, and is taken over.
let lockFile: string | undefined;
export function useSendLock(file: string | undefined) { lockFile = file || undefined; }
export const STALE_MS = 180_000;
export async function withFileLock<T>(dir: string, fn: () => Promise<T>, o: { waitMs?: number; pollMs?: number; staleMs?: number } = {}): Promise<T> {
  const fs = await import('node:fs');
  const until = Date.now() + (o.waitMs ?? 240_000);
  for (;;) {
    try { fs.mkdirSync(dir); break; } catch (e: any) {
      if (e?.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(dir).mtimeMs > (o.staleMs ?? STALE_MS)) { fs.rmSync(dir, { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() > until) throw new Error('another process holds the send lock; nothing was sent');
      await new Promise((r) => setTimeout(r, o.pollMs ?? 250));
    }
  }
  try { return await fn(); } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ } }
}

/** Sends in turn and gives the hash back at once; the next one goes out when this one is mined (or after `ms`). */
export function sendInTurn<T>(send: () => Promise<T>, mined: (hash: T) => Promise<unknown>, ms = 30_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    void inTurn(async () => {
      let hash: T;
      try { hash = await send(); } catch (e) { reject(e); return; }
      resolve(hash);
      let t: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([mined(hash).catch(() => {}), new Promise((r) => { t = setTimeout(r, ms); })]);
      clearTimeout(t);
    });
  });
}
