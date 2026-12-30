// A small generic proxy: R0_SIDECAR="/api/<path>=127.0.0.1:<port>" (several separated by commas; default empty) hands
// every request under that path to a separate process on this machine, as it came, streams included. The body is
// limited to 32 KB, the caller's address goes along in x-r0-caller (for that process's own rate limits), and when the
// process does not answer the gateway says 503 at once; nothing else of r0 notices.
import http from 'node:http';

export interface Sidecar { prefix: string; host: string; port: number }
export const SIDECAR_MAX_BODY = 32 * 1024;
export const SIDECAR_TIMEOUT_MS = 20_000;

/** Only loopback targets and plain path prefixes are accepted; anything else is left out. */
export function parseSidecars(s: string | undefined): Sidecar[] {
  const out: Sidecar[] = [];
  for (const part of (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\/[a-z0-9/_-]{1,60}?)\/?=(127\.0\.0\.1|localhost):(\d{2,5})$/i.exec(part);
    if (!m) continue;
    const port = Number(m[3]);
    if (port < 1024 || port > 65535) continue;
    // the gateway sees paths without the /api nginx puts in front
    out.push({ prefix: m[1].replace(/^\/api(?=\/)/, ''), host: '127.0.0.1', port });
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
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > SIDECAR_MAX_BODY) { req.resume(); return fail(res, 413, 'too large'); }
  const headers: Record<string, string> = {};
  for (const k of ['content-type', 'accept', 'origin', 'last-event-id', 'x-rooms-key', 'user-agent']) { const v = req.headers[k]; if (typeof v === 'string') headers[k] = v; }
  headers['x-r0-caller'] = caller;
  const stream = /text\/event-stream/.test(String(req.headers.accept ?? '')) || /\/live(\?|$)/.test(path);
  const up = http.request({ host: s.host, port: s.port, method: req.method, path, headers, timeout: 3000 }, (r) => {
    const out: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && !['connection', 'transfer-encoding', 'keep-alive'].includes(k)) out[k] = v as string | string[];
    if (stream) out['x-accel-buffering'] = 'no';
    res.writeHead(r.statusCode ?? 502, out);
    r.pipe(res);
    r.on('error', () => res.destroy());
  });
  // a connect timeout for everything; a whole-request timeout only for plain requests (a live stream stays open)
  up.on('timeout', () => { if (!res.headersSent || !stream) up.destroy(new Error('timeout')); });
  up.on('response', () => up.setTimeout(stream ? 0 : SIDECAR_TIMEOUT_MS));
  up.on('error', () => fail(res, 503, 'this part of r0 is not running right now'));
  res.on('close', () => up.destroy());
  let size = 0;
  req.on('data', (c: Buffer) => { size += c.length; if (size > SIDECAR_MAX_BODY) { up.destroy(); req.destroy(); fail(res, 413, 'too large'); } else up.write(c); });
  req.on('end', () => up.end());
  req.on('error', () => up.destroy());
}
