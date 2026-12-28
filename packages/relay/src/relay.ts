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
import { createHash } from 'node:crypto';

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
/** Like free credits, the free Shielded trial is counted per IP address at r0, so a relay cannot hand it out. */
export const TRIAL_REFUSED = 'The free Shielded trial is given out by r0 per IP address, so it is not available through a third-party relay. Use an invite code (Settings, under Shielded), or try Shielded on app.r0.computer.';
const PASS_REQ_HEADERS = ['content-type', 'payment-signature', 'x-payment', 'if-none-match']; // x402 payment headers; a conditional read of a public list
const PASS_RES_HEADERS = ['content-type', 'cache-control', 'etag', 'payment-required', 'payment-response', 'x-payment-response'];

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
        if (p === '/credits/shielded-trial') { counts.refused++; return send(res, 403, { error: TRIAL_REFUSED }); }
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

/** Checks an app copy made by `mirror` before it is served: every file listed in its build manifest is there with the
 *  listed hash, and the list adds up to the manifest's root. Throws a plain sentence that says what to do. */
export function checkAppDir(dir: string): { root: string; files: number } {
  const again = `Make a fresh copy: node r0-relay.mjs mirror ${dir}`;
  let m: { root: string; files: Record<string, string> };
  try { m = JSON.parse(fs.readFileSync(path.join(dir, 'build-manifest.json'), 'utf8')); }
  catch { throw new Error(`${dir} holds no app copy (no build-manifest.json). ${again}`); }
  const paths = Object.keys(m?.files ?? {}).sort();
  if (!paths.length || paths.some((p) => !/^\/[\w./-]+$/.test(p) || p.includes('..'))) throw new Error(`${dir}/build-manifest.json is not a build manifest. ${again}`);
  const root = createHash('sha256').update(paths.map((p) => `${m.files[p]}  ${p}\n`).join('')).digest('hex');
  if (root !== m.root) throw new Error(`${dir}/build-manifest.json does not add up to its root hash. ${again}`);
  for (const p of paths) {
    let b: Buffer;
    try { b = fs.readFileSync(path.join(dir, p)); } catch { throw new Error(`${dir}${p} is missing. ${again}`); }
    if (createHash('sha256').update(b).digest('hex') !== m.files[p]) throw new Error(`${dir}${p} was changed after the copy was made, so users would get an app that is not the published one. ${again}`);
  }
  return { root, files: paths.length };
}

export const USAGE = `r0-relay: a relay for r0 (docs: https://docs.r0.computer/relay.html)

  node r0-relay.mjs                         run the relay (settings below)
  node r0-relay.mjs mirror <dir> [root]     copy the app into <dir>, every file checked against its build manifest;
                                            with [root] (64 hex, from node r0.mjs verify-app) it stops on another build

Settings (environment variables): HOST (127.0.0.1), PORT (8080), R0_APP_DIR (serve the copy in this folder),
R0_GATEWAY (https://app.r0.computer/api), R0_RELAY_LIMIT (360 per IP per minute), R0_TRUST_PROXY=1 (client IP from
X-Forwarded-For), R0_APP_ORIGIN (https://app.r0.computer, where mirror copies from).`;

/** The command line, as a function so tests can run it. Returns the exit code for a finished command, or the server. */
export async function relayCli(argv: string[], env: Record<string, string | undefined>, out: (s: string) => void, err: (s: string) => void): Promise<number | http.Server> {
  const [cmd, ...rest] = argv;
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') { out(USAGE); return 0; }
  if (cmd === 'mirror') {
    const [dir, root, extra] = rest;
    if (!dir || extra !== undefined) { err('usage: node r0-relay.mjs mirror <dir> [root hash]'); return 2; }
    if (root !== undefined && !/^[0-9a-f]{64}$/.test(root)) { err(`mirror: "${root}" is not a root hash (64 hex characters, as node r0.mjs verify-app prints it).`); return 2; }
    try { out(JSON.stringify({ event: 'mirrored', ...(await mirrorApp(env.R0_APP_ORIGIN ?? 'https://app.r0.computer', path.resolve(dir), fetch, root)), dir })); return 0; }
    catch (e: any) { err('mirror failed: ' + e.message); return 1; }
  }
  if (cmd !== undefined) { err(`Unknown command "${cmd}".\n\n${USAGE}`); return 2; }
  const host = env.HOST || '127.0.0.1', portText = env.PORT || '8080', port = Number(portText);
  if (!/^\d+$/.test(portText) || port > 65535) { err(`PORT=${portText} is not a port number (0 to 65535).`); return 2; }
  const limitText = env.R0_RELAY_LIMIT ?? '360';
  if (!/^\d+$/.test(limitText) || Number(limitText) < 1) { err(`R0_RELAY_LIMIT=${limitText} is not a number of requests per minute (1 or more).`); return 2; }
  let app: { root: string; files: number } | undefined;
  if (env.R0_APP_DIR) { try { app = checkAppDir(path.resolve(env.R0_APP_DIR)); } catch (e: any) { err(e.message); return 1; } }
  const gateway = env.R0_GATEWAY || 'https://app.r0.computer/api';
  const srv = startRelay({
    gateway, appDir: env.R0_APP_DIR || undefined, host, port, limitPerMin: Number(limitText), trustProxy: env.R0_TRUST_PROXY === '1',
    log: (x) => out(JSON.stringify({ t: new Date().toISOString().slice(0, 16), ...x })),
  });
  return await new Promise<number | http.Server>((done) => {
    srv.once('listening', () => { out(JSON.stringify({ event: 'relay_start', host, port: (srv.address() as any).port, gateway, app: app ? { root: app.root, files: app.files } : false })); done(srv); });
    srv.once('error', (e: any) => {
      err(e.code === 'EADDRINUSE' ? `Port ${port} on ${host} is already in use (another relay?). Stop it, or pick another one with PORT=...`
        : e.code === 'EACCES' ? `Not allowed to listen on port ${port}: ports below 1024 need extra rights. Use PORT=8080 behind your TLS proxy.`
        : e.code === 'EADDRNOTAVAIL' || e.code === 'ENOTFOUND' ? `HOST=${host} is not an address of this machine.`
        : `Could not start: ${e.message}`);
      done(1);
    });
  });
}

// CLI: see USAGE
if (process.argv[1] && /r0-relay(\.m?js)?$|relay\.ts$/.test(process.argv[1])) {
  relayCli(process.argv.slice(2), process.env, (s) => console.log(s), (s) => console.error(s)).then((r) => { if (typeof r === 'number') process.exit(r); });
}
