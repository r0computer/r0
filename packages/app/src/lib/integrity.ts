// "Verify this app": compares the files this browser loaded with the build manifest (SHA-256 of every file, source
// commit, one root hash). The same commit always builds byte-identical files, and every deploy publishes the root
// hash in the docs, so anyone can compare. Limits: the manifest comes from the same server as the app, so this
// catches a partial or accidental mismatch and lets you compare with the published hash; it cannot by itself
// prove the server is honest.
import { plainNetError } from './netError.ts';
export interface BuildManifest { format: string; commit: string; dirty: boolean; root: string; files: Record<string, string> }
export interface IntegrityCheck { id: string; label: string; status: 'pass' | 'fail' | 'warn' | 'skip'; detail?: string; by: string }

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const sha256Hex = async (b: ArrayBuffer | Uint8Array) => hex(await crypto.subtle.digest('SHA-256', b as BufferSource));

/** Root hash: SHA-256 over "<sha256>  <path>\n" lines, sorted by path (same as sha256sum output). */
export async function manifestRoot(files: Record<string, string>): Promise<string> {
  const lines = Object.keys(files).sort().map((f) => `${files[f]}  ${f}\n`).join('');
  return sha256Hex(new TextEncoder().encode(lines));
}

/** Pure comparison (tested): the manifest's own root, each fetched file, and files loaded but not listed. */
export async function compare(m: BuildManifest, fetched: Record<string, string>, importMap?: Record<string, string>): Promise<IntegrityCheck[]> {
  const by = 'your browser';
  const out: IntegrityCheck[] = [];
  const root = await manifestRoot(m.files ?? {});
  out.push({ id: 'root', label: 'The file list adds up to the root hash in the manifest', status: root === m.root ? 'pass' : 'fail', detail: root, by });
  out.push({ id: 'commit', label: 'The build names its source commit', status: m.commit && !m.dirty ? 'pass' : 'warn', detail: m.commit ? m.commit + (m.dirty ? ' (built with uncommitted changes)' : '') : 'no commit recorded', by });
  const paths = Object.keys(fetched).sort();
  const unknown = paths.filter((p) => !(p in m.files));
  const bad = paths.filter((p) => p in m.files && m.files[p] !== fetched[p]);
  out.push({ id: 'files', label: `Every file this page loaded matches the manifest (${paths.length - unknown.length - bad.length} of ${paths.length})`, status: bad.length || unknown.length ? 'fail' : paths.length ? 'pass' : 'skip', detail: [...bad.map((p) => 'changed: ' + p), ...unknown.map((p) => 'not in manifest: ' + p)].join(', ') || undefined, by });
  if (importMap) {
    const js = Object.keys(m.files).filter((f) => /^\/assets\/.*\.js$/.test(f));
    const missing = js.filter((f) => !importMap[f]);
    out.push({ id: 'sri', label: `Every script chunk is pinned by an integrity hash the browser enforces (${js.length - missing.length} of ${js.length})`, status: missing.length ? 'fail' : 'pass', detail: missing.join(', ') || undefined, by });
  }
  return out;
}

/** Same-origin files this page has loaded so far (scripts, styles, fonts, the page itself). */
export function loadedPaths(): string[] {
  const set = new Set<string>(['/index.html']);
  for (const e of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
    const u = new URL(e.name);
    if (u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname === '/build-manifest.json') continue;
    if (/^\/(assets|fonts|icons)\//.test(u.pathname) || u.pathname === '/manifest.webmanifest') set.add(u.pathname);
  }
  return [...set];
}

export function importMapIntegrity(): Record<string, string> | undefined {
  try { return JSON.parse(document.querySelector('script[type="importmap"]')?.textContent ?? 'null')?.integrity; } catch { return undefined; }
}

/** Fetches the manifest and the given files (from the browser cache where possible) and compares. */
export async function verifyApp(paths: string[]): Promise<{ manifest?: BuildManifest; checks: IntegrityCheck[] }> {
  let m: BuildManifest;
  try {
    const r = await fetch('/build-manifest.json', { cache: 'no-store', credentials: 'omit' });
    if (!r.ok) throw new Error(`status ${r.status}`);
    m = await r.json();
  } catch (e: any) {
    return { checks: [{ id: 'manifest', label: 'Fetch the build manifest', status: 'fail', detail: plainNetError(e), by: 'your browser' }] };
  }
  const fetched: Record<string, string> = {};
  await Promise.all(paths.map(async (p) => {
    try {
      const r = await fetch(p === '/index.html' ? '/' : p, { cache: p === '/index.html' ? 'no-store' : 'force-cache', credentials: 'omit' });
      fetched[p] = r.ok ? await sha256Hex(await r.arrayBuffer()) : 'missing';
    } catch { fetched[p] = 'missing'; }
  }));
  return { manifest: m, checks: await compare(m, fetched, importMapIntegrity()) };
}
