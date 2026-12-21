// App pinning (opt-in): the service worker keeps serving the build this browser has, page included. A new build
// installs next to it and waits. Before offering it, the app checks the waiting build: every file the worker cached
// matches the build's manifest, the manifest adds up to its root, and that root is in r0's public key log (checked
// by this browser). Only then can you switch, and only when you choose to. Settings stay on this device.
import type { KeyLogEntry } from '../../../attest/src/tlog.ts';
import { manifestRoot, sha256Hex, type BuildManifest } from './integrity.ts';
import { keyLogCheck, lastKeyLog } from './keyLog.ts';
import type { Config } from './api.ts';

const PIN = 'r0-pin', KEY = '/__r0-pin';

export interface WaitingBuild { root: string; commit: string; files: number; filesOk: boolean; inLog: boolean; ok: boolean; detail: string; worker?: ServiceWorker }

/** Pure (tested): judges a waiting build from its manifest, the hashes of every entry the worker cached (keyed by
 *  path, as cached), the key log, and the build running now. The page every navigation gets ("/") must equal the
 *  manifest's index.html; a build logged before the current one is a downgrade and is not offered. */
export async function judgeBuild(m: BuildManifest | undefined, cached: Record<string, string>, log: { ok: boolean; entries?: KeyLogEntry[]; witnessFail?: boolean }, currentRoot?: string): Promise<WaitingBuild> {
  if (!m || typeof m.root !== 'string' || !m.files || typeof m.files !== 'object') return { root: '', commit: '', files: 0, filesOk: false, inLog: false, ok: false, detail: 'the new build has no readable manifest' };
  const bad: string[] = [];
  if (await manifestRoot(m.files) !== m.root) bad.push('its file list does not add up to its root');
  const keys = Object.keys(cached);
  if (!('/' in cached)) bad.push('its start page is missing');
  for (const k of keys) {
    if (/[?#]/.test(k)) { bad.push(`${k} is not a plain file`); continue; }
    const p = k === '/' ? '/index.html' : k;
    if (!Object.hasOwn(m.files, p)) bad.push(`${k} is not in its manifest`);
    else if (m.files[p] !== cached[k]) bad.push(`${k} differs from its manifest`);
  }
  const ents = log.ok && !log.witnessFail ? log.entries ?? [] : [];
  const idx = ents.findIndex((e) => e.kind === 'app-build' && e.value === m.root);
  const cur = currentRoot ? ents.findIndex((e) => e.kind === 'app-build' && e.value === currentRoot) : -1;
  const inLog = idx >= 0;
  const filesOk = !bad.length;
  const why = [...bad.slice(0, 3), ...(bad.length > 3 ? [`${bad.length - 3} more`] : [])];
  if (!log.ok || log.witnessFail) why.push('r0\'s public key log could not be checked');
  else if (!inLog) why.push('its root is not in r0\'s public key log');
  else if (m.root === currentRoot) why.push('it is the build you already have');
  else if (cur >= 0 && idx < cur) why.push('it was logged before the build you have (an older build)');
  const ok = filesOk && inLog && !why.length;
  return { root: m.root, commit: typeof m.commit === 'string' ? m.commit : '', files: keys.length, filesOk, inLog, ok,
    detail: why.length ? why.join('; ') : `${keys.length} files match its manifest; its root is in r0's public key log, after the build you have` };
}

const sw = () => ('serviceWorker' in navigator ? navigator.serviceWorker : undefined);

export async function pinned(): Promise<boolean> {
  try { const r = await (await caches.open(PIN)).match(KEY); return !!(r && (await r.json())?.on); } catch { return false; }
}

/** Turning pinning off lets a waiting build take over (the app reloads into it). */
export async function setPinned(on: boolean): Promise<void> {
  const c = await caches.open(PIN);
  await c.put(KEY, new Response(JSON.stringify({ on, at: new Date().toISOString() }), { headers: { 'content-type': 'application/json' } }));
  if (!on) { const w = (await sw()?.getRegistration())?.waiting; if (w) await useWaiting(); }
}

async function cacheOf(w: ServiceWorker): Promise<string | undefined> {
  const ch = new MessageChannel();
  const p = new Promise<string | undefined>((res) => { ch.port1.onmessage = (e) => res(typeof e.data?.cache === 'string' ? e.data.cache : undefined); setTimeout(() => res(undefined), 3000); });
  w.postMessage({ type: 'r0-build' }, [ch.port2]);
  return p;
}

/** The build waiting behind the pinned one, checked; undefined when there is none. */
export async function waitingBuild(c: Config): Promise<WaitingBuild | undefined> {
  const reg = await sw()?.getRegistration();
  if (!reg) return undefined;
  try { await reg.update(); } catch { /* offline */ }
  const w = reg.waiting ?? (reg.installing && await new Promise<ServiceWorker | null>((res) => {
    const i = reg.installing!; i.addEventListener('statechange', () => { if (i.state === 'installed') res(reg.waiting); else if (i.state === 'redundant') res(null); });
  }));
  if (!w) return undefined;
  const name = await cacheOf(w);
  // The waiting worker names its cache; it must not be the cache of the build running now (or any non-shell cache).
  const active = reg.active ? await cacheOf(reg.active) : undefined;
  if (!name || !/^r0-shell-[0-9a-z]+$/.test(name) || name === active) return { root: '', commit: '', files: 0, filesOk: false, inLog: false, ok: false, detail: 'the waiting build does not name a cache of its own' };
  const cache = await caches.open(name);
  let m: BuildManifest | undefined;
  try { m = await (await cache.match('/build-manifest.json'))?.json(); } catch { m = undefined; }
  const cached: Record<string, string> = {};
  for (const req of await cache.keys()) {
    if (new URL(req.url).pathname === '/build-manifest.json' && !new URL(req.url).search) continue;
    const r = await cache.match(req);
    const u = new URL(req.url);
    if (r) cached[u.pathname + u.search] = await sha256Hex(await r.arrayBuffer());
  }
  const check = await keyLogCheck(c, true);
  const kl = lastKeyLog();
  let currentRoot: string | undefined;
  try { currentRoot = (await (await fetch('/build-manifest.json', { credentials: 'omit' })).json())?.root; } catch { currentRoot = undefined; }
  return { ...(await judgeBuild(m, cached, { ok: check.status === 'pass', entries: kl?.entries, witnessFail: kl?.witness?.status === 'fail' }, currentRoot)), worker: w };
}

/** Switches to the waiting build and reloads into it. With `judged`, only if that is still the waiting build. */
export async function useWaiting(judged?: ServiceWorker): Promise<void> {
  const s = sw(), w = (await s?.getRegistration())?.waiting;
  if (!s || !w) return;
  if (judged && w !== judged) throw new Error('a different build is waiting now; check again');
  await new Promise<void>((res) => { s.addEventListener('controllerchange', () => res(), { once: true }); w.postMessage({ type: 'r0-use-waiting-build' }); setTimeout(res, 5000); });
  location.reload();
}
