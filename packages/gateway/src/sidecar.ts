// A small generic proxy: R0_SIDECAR="/api/<path>=127.0.0.1:<port>" (several separated by commas; default empty) hands
// every request under that path to a separate process on this machine, as it came, streams included. The body is
// limited to 32 KB and an answer to 20 s unless the entry says otherwise ("/api/x=127.0.0.1:8097;body=3m;wait=30s",
// at most 8 MB and 60 s), the caller's address goes along in x-r0-caller (for that process's own rate limits), the
// caller's own x-r0-* headers go along as they are (signatures, keys), and when the process does not answer the gateway
// says 503 at once; nothing else of r0 notices. ";key=<hex>" puts that value in x-r0-key of every request it hands on
// (a process that still asks for a preview key is opened to everybody without changing it; r0 mail's locked machine).
import http from 'node:http';

export interface Sidecar { prefix: string; host: string; port: number; /** bytes, when not the default */ body?: number; /** ms, when not the default */ wait?: number; /** set as x-r0-key on every request handed on */ key?: string }
export const SIDECAR_MAX_BODY = 32 * 1024;
export const SIDECAR_TIMEOUT_MS = 20_000;

/** Only loopback targets and plain path prefixes are accepted; anything else is left out. */
export function parseSidecars(s: string | undefined): Sidecar[] {
  const out: Sidecar[] = [];
  for (const part of (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [main, ...opts] = part.split(';').map((x) => x.trim());
    const m = /^(\/[a-z0-9/_-]{1,60}?)\/?=(127\.0\.0\.1|localhost):(\d{2,5})$/i.exec(main);
    if (!m) continue;
    const port = Number(m[3]);
    if (port < 1024 || port > 65535) continue;
    let body: number | undefined, wait: number | undefined, key: string | undefined, bad = false;
    for (const o of opts) {
      const b = /^body=(\d{1,7})(k|m)?$/i.exec(o), w = /^wait=(\d{1,2})s$/i.exec(o), k = /^key=([0-9a-f]{16,128})$/i.exec(o);
      if (b) body = Number(b[1]) * (b[2]?.toLowerCase() === 'm' ? 1024 * 1024 : b[2] ? 1024 : 1);
      else if (w) wait = Number(w[1]) * 1000;
      else if (k) key = k[1];
      else bad = true;
    }
    if (bad || (body !== undefined && (body < 1 || body > 8 * 1024 * 1024)) || (wait !== undefined && (wait < 1000 || wait > 60_000))) continue;
    // the gateway sees paths without the /api nginx puts in front
    out.push({ prefix: m[1].replace(/^\/api(?=\/)/, ''), host: '127.0.0.1', port, ...(body ? { body } : {}), ...(wait ? { wait } : {}), ...(key ? { key } : {}) });
  }
  return out;
}
export const sidecarFor = (list: Sidecar[], path: string) => list.find((s) => path === s.prefix || path.startsWith(s.prefix + '/') || path.startsWith(s.prefix + '?'));

const fail = (res: http.ServerResponse, status: number, error: string) => {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify({ error }));
};

export function proxySidecar(req: http.IncomingMessage, res: http.ServerResponse, s: Sidecar, path: string, caller: string) {
  const max = s.body ?? SIDECAR_MAX_BODY, declared = Number(req.headers['content-length'] ?? 0);
  if (declared > max) { req.resume(); return fail(res, 413, 'too large'); }
  const headers: Record<string, string> = {};
  for (const k of ['content-type', 'accept', 'origin', 'last-event-id', 'x-rooms-key', 'user-agent']) { const v = req.headers[k]; if (typeof v === 'string') headers[k] = v; }
  for (const [k, v] of Object.entries(req.headers)) if (k.startsWith('x-r0-') && typeof v === 'string' && v.length <= 1024) headers[k] = v;
  headers['x-r0-caller'] = caller; // set here, never taken from the caller
  if (s.key) headers['x-r0-key'] = s.key;
  const stream = /text\/event-stream/.test(String(req.headers.accept ?? '')) || /\/live(\?|$)/.test(path);
  const up = http.request({ host: s.host, port: s.port, method: req.method, path, headers, timeout: s.wait ?? 3000 }, (r) => { // a long poll answers only at its end: an entry with wait= may be silent that long
    const out: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && !['connection', 'transfer-encoding', 'keep-alive'].includes(k)) out[k] = v as string | string[];
    if (stream) out['x-accel-buffering'] = 'no';
    res.writeHead(r.statusCode ?? 502, out);
    r.pipe(res);
    r.on('error', () => res.destroy());
  });
  // a connect timeout for everything; a whole-request timeout only for plain requests (a live stream stays open)
  up.on('timeout', () => { if (!res.headersSent || !stream) up.destroy(new Error('timeout')); });
  up.on('response', () => up.setTimeout(stream ? 0 : s.wait ?? SIDECAR_TIMEOUT_MS));
  up.on('error', () => fail(res, 503, 'this part of r0 is not running right now'));
  res.on('close', () => up.destroy());
  let size = 0;
  req.on('data', (c: Buffer) => { size += c.length; if (size > max) { up.destroy(); req.destroy(); fail(res, 413, 'too large'); } else up.write(c); });
  req.on('end', () => up.end());
  req.on('error', () => up.destroy());
}
