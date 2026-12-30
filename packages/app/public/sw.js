// Offline shell: caches the static app only (the voice model, if downloaded, keeps its own r0-voice-* cache). Never caches /api/ (all API traffic is encrypted and live).
// App pinning (opt-in, Settings): while pinned, this worker keeps serving the build it cached, page included. A new
// build installs next to it and waits; the app checks the waiting build (its files against its manifest, its root in
// r0's public key log) and switches only when you accept it.
const CACHE = 'r0-shell-__BUILD__';
const PIN = 'r0-pin';
const pinned = () => caches.open(PIN).then((c) => c.match('/__r0-pin')).then((r) => (r ? r.json() : null)).then((p) => !!p?.on).catch(() => false);
const mine = (req) => caches.open(CACHE).then((c) => c.match(req));
// Voice runtime files were hash-checked when downloaded into the r0-voice-* cache; serve them only from there.
const voice = (req) => caches.keys().then((ks) => ks.filter((k) => k.startsWith('r0-voice-')).reduce((p, k) => p.then((hit) => hit || caches.open(k).then((c) => c.match(req))), Promise.resolve(undefined)));
// NIGHT-1ar: a first visit downloaded every file the page had just loaded a second time (all with no-store), on a
// phone's first load, competing with it. /assets/ names carry a hash of their content (one name, one content), so
// those may come from the browser's HTTP cache; the page and the manifests are still fetched fresh. App pinning
// checks the cached files against the build's manifest either way.
const hashed = (f) => /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(f);
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => fetch('/asset-manifest.json', { cache: 'no-store' }).then((r) => r.json()).then((files) => c.addAll(['/', '/build-manifest.json', ...files].map((f) => new Request(f, { cache: hashed(f) ? 'default' : 'no-store' })))))
    .then(pinned).then((p) => (p ? undefined : self.skipWaiting())));
});
// SA-staletab: a deploy removes the old build's files from the server, but a tab opened before it still runs the old
// build and loads parts of it on demand. So the shell caches of the last KEEP builds stay (oldest dropped first; the
// cache list keeps creation order) and serve /assets/ files the current build does not have. Those names carry a hash
// of their content, so an old name can only ever mean the old file.
const KEEP = 3;
const older = () => caches.keys().then((ks) => ks.filter((k) => k.startsWith('r0-shell-') && k !== CACHE));
const old = (req) => older().then((ks) => ks.reverse().reduce((p, k) => p.then((hit) => hit || caches.open(k).then((c) => c.match(req))), Promise.resolve(undefined)));
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => {
    const shells = ks.filter((k) => k.startsWith('r0-shell-') && k !== CACHE);
    const keep = new Set(shells.slice(-KEEP));
    return Promise.all(ks.filter((k) => k !== CACHE && k !== PIN && !k.startsWith('r0-voice-') && !keep.has(k)).map((k) => caches.delete(k)));
  }).then(() => self.clients.claim()));
});
// NIGHT-1v: tapping the "answer ready" notice brings r0 back (or opens it)
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => (cs.length ? cs[0].focus() : self.clients.openWindow('/'))));
});
self.addEventListener('message', (e) => {
  if (e.data?.type === 'r0-use-waiting-build') self.skipWaiting();
  if (e.data?.type === 'r0-build' && e.ports?.[0]) e.ports[0].postMessage({ cache: CACHE });
  if (e.data?.type === 'r0-take-share' && e.ports?.[0]) { const s = shared && Date.now() - shared.at < SHARE_MS ? shared : null; shared = null; e.ports[0].postMessage(s && { title: s.title, text: s.text, url: s.url, files: s.files }); }
});
// NIGHT-1u: "Share → r0" (Web Share Target). The share is posted here and taken by this worker, so it never reaches
// r0's server; it is kept in memory only, until the app takes it (once) or for 5 minutes.
let shared = null;
const SHARE_MS = 5 * 60_000;
async function takeShareRequest(req) {
  try {
    const f = await req.formData(), s = (k) => { const v = f.get(k); return typeof v === 'string' ? v.slice(0, 100_000) : ''; };
    shared = { title: s('title'), text: s('text'), url: s('url'), files: f.getAll('files').filter((x) => typeof x !== 'string' && x.size > 0).slice(0, 10), at: Date.now() };
  } catch { shared = null; }
  return Response.redirect('/?share=1', 303);
}
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method === 'POST' && u.origin === location.origin && u.pathname === '/share-target') { e.respondWith(takeShareRequest(e.request)); return; }
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    // The app lives at / (its pages are #/ routes): a page at any other path of this origin is not this worker's to
    // answer, also while the app is pinned (it would get the app's own page instead).
    if (u.pathname !== '/' && u.pathname !== '/index.html') return;
    e.respondWith(pinned().then((p) => (p ? mine('/').then((hit) => hit || fetch(e.request)) : fetch(e.request).catch(() => mine('/')))));
    return;
  }
  if (u.pathname === '/build-manifest.json') {
    // The manifest of the build this worker serves while pinned; the live one otherwise.
    e.respondWith(pinned().then((p) => (p ? mine('/build-manifest.json').then((hit) => hit || fetch(e.request)) : fetch(e.request))));
    return;
  }
  // APP-look intro: the films and their pictures are never cached or fetched in advance by this worker; the browser
  // loads them itself (range requests for the films), and only while the intro is open.
  if (u.pathname.startsWith('/intro/')) return;
  // APP-look: the robot pictures are not precached (only the one a screen needs is loaded); the first one fetched is kept.
  if (u.pathname.startsWith('/robot/') && !u.search) {
    e.respondWith(mine(e.request).then((hit) => hit || old(e.request)).then((hit) => hit || fetch(e.request).then((r) => {
      if (r.ok) { const c = r.clone(); void caches.open(CACHE).then((k) => k.put(e.request, c)).catch(() => {}); }
      return r;
    })));
    return;
  }
  e.respondWith((u.pathname.startsWith('/voice/') ? voice(e.request) : mine(e.request))
    .then((hit) => hit || (u.pathname.startsWith('/assets/') && !u.search ? old(e.request) : undefined))
    .then((hit) => hit || fetch(e.request)));
});
