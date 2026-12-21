// Everything r0 sends with its testnet key goes out one at a time: receipt batches, key log heads, the enclave registry
// and payments from passkey accounts. Two at once would take the same transaction number, so that one replaces the
// other. One queue for the whole process: the gateway looks for the chain again every few minutes and then has a new
// Chain object, while the old one may still be sending.
let last: Promise<unknown> = Promise.resolve();
export function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const p = last.then(fn, fn);
  last = p.catch(() => {});
  return p;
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
