// APP-look preview only (built with R0_PREVIEW_NS): the preview runs on the app's own origin under a path of its own,
// so it would share the real app's storage. Before any other module runs, every storage name this page uses gets the
// preview's prefix: localStorage/sessionStorage keys, IndexedDB names, Cache API names, the private file system,
// Web Locks and BroadcastChannel names (a panic wipe in the preview must never reach the real app's tabs). The real
// app's service worker is left alone. In a normal build R0_PREVIEW_NS is empty and this file is empty after building.
const NS: string = (import.meta as any).env?.VITE_R0_PREVIEW_NS ?? '';

if (NS) {
  const P = NS + ':';
  const mine = (k: string) => k.startsWith(P);
  // ---- localStorage / sessionStorage ----
  const S = Storage.prototype;
  const get = S.getItem, set = S.setItem, rem = S.removeItem, key = S.key;
  const lenOf = Object.getOwnPropertyDescriptor(S, 'length')!.get!;
  const own = (s: Storage) => { const out: string[] = []; const n = lenOf.call(s); for (let i = 0; i < n; i++) { const k = key.call(s, i); if (k && mine(k)) out.push(k); } return out; };
  S.getItem = function (k: string) { return get.call(this, P + k); };
  S.setItem = function (k: string, v: string) { set.call(this, P + k, v); };
  S.removeItem = function (k: string) { rem.call(this, P + k); };
  S.key = function (i: number) { const k = own(this)[i]; return k === undefined ? null : k.slice(P.length); };
  S.clear = function () { for (const k of own(this)) rem.call(this, k); };
  Object.defineProperty(S, 'length', { configurable: true, get() { return own(this).length; } });
  // ---- IndexedDB ----
  const idb = IDBFactory.prototype;
  const open = idb.open, del = idb.deleteDatabase, dbs = idb.databases;
  idb.open = function (name: string, v?: number) { return v === undefined ? open.call(this, P + name) : open.call(this, P + name, v); };
  idb.deleteDatabase = function (name: string) { return del.call(this, P + name); };
  if (dbs) idb.databases = async function () { return (await dbs.call(this)).filter((d) => d.name && mine(d.name)).map((d) => ({ ...d, name: d.name!.slice(P.length) })); };
  // ---- Cache API ----
  if (typeof CacheStorage !== 'undefined') {
    const C = CacheStorage.prototype;
    const copen = C.open, chas = C.has, cdel = C.delete, ckeys = C.keys;
    C.open = function (n: string) { return copen.call(this, P + n); };
    C.has = function (n: string) { return chas.call(this, P + n); };
    C.delete = function (n: string) { return cdel.call(this, P + n); };
    C.keys = async function () { return (await ckeys.call(this)).filter(mine).map((k) => k.slice(P.length)); };
    C.match = async function (req: RequestInfo | URL, o?: MultiCacheQueryOptions) {
      for (const k of await ckeys.call(this)) if (mine(k)) { const r = await (await copen.call(this, k)).match(req, o); if (r) return r; }
      return undefined;
    };
  }
  // ---- private file system ----
  const sm = (globalThis as any).StorageManager?.prototype;
  if (sm?.getDirectory) { const gd = sm.getDirectory; sm.getDirectory = async function () { return (await gd.call(this)).getDirectoryHandle(NS, { create: true }); }; }
  // ---- Web Locks ----
  const lm = (globalThis as any).LockManager?.prototype;
  if (lm?.request) { const rq = lm.request; lm.request = function (name: string, ...rest: unknown[]) { return rq.call(this, P + name, ...rest); }; }
  // ---- BroadcastChannel ----
  if (typeof BroadcastChannel !== 'undefined') {
    const B = BroadcastChannel;
    (globalThis as any).BroadcastChannel = class extends B { constructor(name: string) { super(P + name); } };
  }
  // ---- the real app's service worker: not registered, not removed, not asked ----
  const sw = (globalThis as any).ServiceWorkerContainer?.prototype;
  if (sw) {
    sw.register = () => Promise.reject(new Error('no service worker in the preview'));
    sw.getRegistrations = async () => [];
    Object.defineProperty(sw, 'controller', { configurable: true, get: () => null });
  }
}

export {};
