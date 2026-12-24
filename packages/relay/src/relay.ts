// r0 relay: run by someone other than r0, so that no single party sees both who you are and what you send.
//
// The relay sees your IP address and an opaque Oblivious HTTP blob (encrypted to r0's gateway key, and the message
// inside is encrypted again to the model enclave). It forwards the blob to the r0 gateway WITHOUT your IP or any of
// your headers. The gateway sees the blob and the relay's IP, never yours.
//
// It also proxies a few public read-only endpoints the app needs (config, registry, receipt proofs) and the paid
// credit purchase, again without your IP, and can serve a copy of the app from the same origin (check it on the
// app's "Verify this app" screen against the published root hash). Nothing is logged except counts.
// Zero dependencies: node:http only. Usage: see docs/relay.md.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

export interface RelayOptions {
  /** r0 gateway API base, e.g. https://app.r0.computer/api */
  gateway: string;
  /** Static app files to serve on this origin (optional). */
  appDir?: string;
  /** OHTTP requests per client IP per minute. */
  limitPerMin?: number;
  maxBody?: number;
  /** Take the client IP from the last address in X-Forwarded-For, the one your proxy adds; earlier ones come from the client and can be made up (only when this relay sits behind your own TLS proxy). */
  trustProxy?: boolean;
  fetchImpl?: typeof fetch;
  log?: (o: Record<string, unknown>) => void;
}

/** Public, read-only gateway endpoints the app calls directly. Nothing else is proxied (no open proxy). */
const PROXY_GET = new Set(['/config', '/registry', '/receipts/proof', '/receipts/batches', '/ohttp-keys', '/ohttp-keys-ext', '/health', '/status']);
const PROXY_POST = new Set(['/credits/buy']);
const PASS_REQ_HEADERS = ['content-type', 'payment-signature', 'x-payment']; // x402 payment headers only
const PASS_RES_HEADERS = ['content-type', 'cache-control', 'payment-required', 'payment-response', 'x-payment-response'];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '': 'application/octet-stream',
};

/** SA-relayfuzz: the key the limit counts by. An IPv6 user usually holds a whole /64, so it counts as one (as the
 *  gateway's free tier does); IPv4 (also IPv4-mapped IPv6) per address. */
export function limitKey(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (v4 || !ip.includes(':')) return v4 ? v4[1] : ip;
  const [head, tail = ''] = ip.toLowerCase().split('%')[0].split('::');
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** Requests per key per window. Old entries are swept at most once a second once the table is big (a sweep on every
 *  new key made each new address cost a full pass); past `cap` live keys a new key is refused until room frees up,
 *  so memory stays bounded. */
export class Limiter {
  private hits = new Map<string, { n: number; t: number }>();
  private lastSweep = 0;
  constructor(private max: number, private windowMs = 60_000, private cap = 200_000, private now = () => Date.now()) {}
  ok(ip: string): boolean {
    const key = limitKey(ip), now = this.now();
    const e = this.hits.get(key);
    if (e && now - e.t <= this.windowMs) return ++e.n <= this.max;
    if (this.hits.size >= this.cap / 4 && now - this.lastSweep >= 1000) { this.lastSweep = now; this.sweep(now); }
    if (!e && this.hits.size >= this.cap) return false;
    this.hits.set(key, { n: 1, t: now });
    return true;
  }
  get size() { return this.hits.size; }
  private sweep(now: number) { for (const [k, v] of this.hits) if (now - v.t > this.windowMs) this.hits.delete(k); }
}

async function readBody(req: http.IncomingMessage, max: number): Promise<Uint8Array | undefined> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > max) return undefined; parts.push(c); }
  return new Uint8Array(Buffer.concat(parts));
}

const SEC_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { ...SEC_HEADERS, 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

export function createRelay(o: RelayOptions) {
  const gw = o.gateway.replace(/\/+$/, '');
  const f = o.fetchImpl ?? fetch;
  const limit = new Limiter(o.limitPerMin ?? 360);
  const maxBody = o.maxBody ?? 1_600_000;
  const log = o.log ?? (() => {});
  const counts = { relayed: 0, proxied: 0, refused: 0 };
  const appDir = o.appDir ? path.resolve(o.appDir) : undefined;

  /** `stop`: end the request to the gateway when the reader leaves (a purchase is read to its end instead). */
  async function pipe(res: http.ServerResponse, up: Response, stop = true) {
    const h: Record<string, string> = { ...SEC_HEADERS };
    for (const k of PASS_RES_HEADERS) { const v = up.headers.get(k); if (v) h[k] = v; }
    res.writeHead(up.status, h);
    if (up.body) {
      const r = up.body.getReader();
      const quit = () => { r.cancel().catch(() => {}); };
      if (stop) { if (res.destroyed) quit(); else res.on('close', quit); }
      for (;;) {
        const { value, done } = await r.read();
        if (done) break;
        if (!res.destroyed && !res.write(value)) await new Promise<void>((ok) => { const go = () => { res.off('drain', go); res.off('close', go); ok(); }; res.on('drain', go); res.on('close', go); }); // a slow reader: wait, hold no more
      }
    }
    res.end();
  }
  /** The same while the gateway has not answered yet. The signal is let go once it has: aborting a fetch whose answer
   *  is being read leaves a rejection nobody handles, which would end this process. */
  async function whileHere(res: http.ServerResponse, ask: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
    const ac = new AbortController(), left = () => ac.abort();
    if (res.destroyed) left(); else res.on('close', left);
    try { return await ask(ac.signal); } finally { res.off('close', left); }
  }

  function serveStatic(p: string, res: http.ServerResponse) {
    if (!appDir) return send(res, 404, { error: 'not found' });
    let rel: string;
    try { rel = decodeURIComponent(p); } catch { return send(res, 400, { error: 'bad path' }); }
    if (rel.includes('\0')) return send(res, 400, { error: 'bad path' });
    let file = path.resolve(appDir, '.' + rel);
    if (file !== appDir && !file.startsWith(appDir + path.sep)) return send(res, 404, { error: 'not found' });
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(appDir, 'index.html'); // app routes use #, so this is the shell
    const ext = path.extname(file);
    const immutable = file.includes(path.sep + 'assets' + path.sep);
    // The file can be unreadable, or gone while `mirror` replaces the folder: a 404, never the end of the process.
    const s = fs.createReadStream(file);
    s.on('error', () => { if (!res.headersSent) send(res, 404, { error: 'not found' }); else res.destroy(); });
    res.on('close', () => s.destroy());
    s.on('open', () => { res.writeHead(200, { ...SEC_HEADERS, 'content-type': MIME[ext] ?? MIME[''], 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' }); s.pipe(res); });
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    let url: URL; // "//" is not a URL; an error thrown here would end the process
    try { url = new URL(req.url ?? '/', 'http://relay'); } catch { res.statusCode = 400; res.end(); req.resume(); return; }
    const ip = (o.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim() : '') || req.socket.remoteAddress || '?';
    try {
      // The OHTTP relay itself: opaque blob in, opaque stream out. Client IP and headers never leave this process.
      if (url.pathname === '/api/relay') {
        if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
        if (!limit.ok(ip)) { counts.refused++; return send(res, 429, { error: 'slow down' }); }
        const body = await readBody(req, maxBody);
        if (!body) { counts.refused++; return send(res, 413, { error: 'too large' }); }
        // Item 125: plain RFC 9458 (message/ohttp-req) passes as such; anything else goes on as the chunked draft.
        const plain = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() === 'message/ohttp-req';
        const up = await whileHere(res, (signal) => f(`${gw}/gateway`, { method: 'POST', headers: { 'content-type': plain ? 'message/ohttp-req' : 'message/ohttp-chunked-req' }, body: body as any, redirect: 'error', signal }));
        counts.relayed++;
        return await pipe(res, up);
      }
      if (url.pathname.startsWith('/api/')) {
        const p = url.pathname.slice(4);
        if (p === '/credits/free') { counts.refused++; return send(res, 403, { error: 'Free daily credits are given out by r0 per IP address, so they are not available through a third-party relay. Buy credits instead, or claim free ones on app.r0.computer.' }); }
        const get = req.method === 'GET' && PROXY_GET.has(p), post = req.method === 'POST' && PROXY_POST.has(p);
        if (!get && !post) return send(res, 404, { error: 'not found' });
        if (!limit.ok(ip)) { counts.refused++; return send(res, 429, { error: 'slow down' }); }
        const headers: Record<string, string> = {};
        for (const k of PASS_REQ_HEADERS) { const v = req.headers[k]; if (typeof v === 'string') headers[k] = v; }
        const body = post ? await readBody(req, 64_000) : undefined;
        if (post && !body) return send(res, 413, { error: 'too large' });
        // a purchase is always finished, whoever leaves
        const ask = (signal?: AbortSignal) => f(`${gw}${p}${url.search}`, { method: req.method, headers, body: body as any, redirect: 'error', signal });
        const up = post ? await ask() : await whileHere(res, ask);
        counts.proxied++;
        return await pipe(res, up, !post);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
      return serveStatic(url.pathname, res);
    } catch (e: any) {
      if (res.destroyed) return; // the user left
      log({ event: 'relay_error', reason: String(e?.name ?? 'error').slice(0, 40) });
      if (!res.headersSent) send(res, 502, { error: 'r0 gateway unreachable' }); else res.end();
    }
  }

  return { handle, counts };
}

export function startRelay(o: RelayOptions & { port: number; host: string }) {
  const r = createRelay(o);
  const srv = http.createServer((req, res) => { r.handle(req, res); });
  srv.requestTimeout = 330_000;
  srv.listen(o.port, o.host);
  const t = setInterval(() => o.log?.({ event: 'relay_counts', ...r.counts }), 3600_000); t.unref();
  return srv;
}

/** Copies the published app into `dir`, checking every file against the build manifest and the manifest's root. */
export async function mirrorApp(origin: string, dir: string, fetchImpl: typeof fetch = fetch, expectRoot?: string): Promise<{ root: string; files: number }> {
  const { createHash } = await import('node:crypto');
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
  const base = origin.replace(/\/+$/, '');
  const m = await (await fetchImpl(base + '/build-manifest.json', { cache: 'no-store' } as any)).json() as { root: string; commit: string; files: Record<string, string> };
  const paths = Object.keys(m.files).sort();
  if (paths.some((p) => !/^\/[\w./-]+$/.test(p) || p.includes('..'))) throw new Error('manifest has an unsafe path');
  const root = sha(new TextEncoder().encode(paths.map((p) => `${m.files[p]}  ${p}\n`).join('')));
  if (root !== m.root) throw new Error('manifest does not add up to its root hash');
  if (expectRoot && root !== expectRoot) throw new Error(`root ${root} is not the expected ${expectRoot}`);
  const tmp = dir + '.partial';
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const p of paths) {
    const r = await fetchImpl(base + (p === '/index.html' ? '/' : p));
    const b = new Uint8Array(await r.arrayBuffer());
    if (!r.ok || sha(b) !== m.files[p]) throw new Error(`${p}: hash does not match the manifest`);
    fs.mkdirSync(path.dirname(path.join(tmp, p)), { recursive: true });
    fs.writeFileSync(path.join(tmp, p), b);
  }
  fs.writeFileSync(path.join(tmp, 'build-manifest.json'), JSON.stringify(m, null, 1) + '\n');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  return { root, files: paths.length };
}

// CLI: node r0-relay.mjs                      run the relay (configured by environment variables, see docs/relay.md)
//      node r0-relay.mjs mirror <dir> [root]  copy the app, verified file by file against its build manifest
if (process.argv[1] && /r0-relay(\.m?js)?$|relay\.ts$/.test(process.argv[1]) && process.argv[2] === 'mirror') {
  const dir = process.argv[3];
  if (!dir) { console.error('usage: r0-relay.mjs mirror <dir> [expected-root-hash]'); process.exit(2); }
  mirrorApp(process.env.R0_APP_ORIGIN ?? 'https://app.r0.computer', path.resolve(dir), fetch, process.argv[4])
    .then((r) => console.log(JSON.stringify({ event: 'mirrored', ...r, dir })), (e) => { console.error('mirror failed: ' + e.message); process.exit(1); });
} else if (process.argv[1] && /r0-relay(\.m?js)?$|relay\.ts$/.test(process.argv[1])) {
  const env = process.env;
  const host = env.HOST ?? '127.0.0.1', port = Number(env.PORT ?? 8080);
  startRelay({
    gateway: env.R0_GATEWAY ?? 'https://app.r0.computer/api', appDir: env.R0_APP_DIR || undefined, host, port,
    limitPerMin: Number(env.R0_RELAY_LIMIT ?? 360), trustProxy: env.R0_TRUST_PROXY === '1',
    log: (x) => console.log(JSON.stringify({ t: new Date().toISOString().slice(0, 16), ...x })),
  });
  console.log(JSON.stringify({ event: 'relay_start', host, port, gateway: env.R0_GATEWAY ?? 'https://app.r0.computer/api', app: !!env.R0_APP_DIR }));
}
