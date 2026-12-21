/** Runs async jobs for the same key one at a time, in call order. Across tabs of this site the Web Locks API
 *  (when the browser has it) holds the same key, so two tabs cannot interleave a read, change and write either. */
const tails = new Map<string, Promise<unknown>>();

export function oneAtATime<T>(key: string, job: () => Promise<T>): Promise<T> {
  const locks = (globalThis as any).navigator?.locks;
  const run = locks?.request ? () => locks.request(`r0:${key}`, job) as Promise<T> : job;
  const p = (tails.get(key) ?? Promise.resolve()).then(run, run);
  const tail = p.then(() => undefined, () => undefined);
  tails.set(key, tail);
  void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
  return p;
}
