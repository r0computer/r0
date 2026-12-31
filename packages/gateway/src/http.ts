import http from 'node:http';
import type { Req, Res } from './types.ts';
import { bodyBytes } from './ohttpLayer.ts';
import { log } from './log.ts';
import { callerIp } from './v1Api.ts';
import { sidecarFor, proxySidecar, type Sidecar } from './sidecar.ts';

// Origins allowed to call the API cross-origin: the Capacitor app (bundled assets at https://localhost).
export const DEFAULT_CORS = ['https://localhost', 'capacitor://localhost'];

/** X3e: what any website may call, for the r0 client in a web page. Nothing here uses cookies or acts for a visitor:
 *  public data, sealed relay messages (paid with credits the page holds) and purchases signed by a wallet. */
export const PUBLIC_ROUTES = new Set(['GET /config', 'POST /attest/collateral', 'GET /credits/packs', 'GET /keylog/head', 'GET /keylog/consistency', 'GET /receipts/batches', 'GET /v1/models', 'POST /relay', 'POST /credits/buy', 'POST /credits/buy/p100', 'POST /credits/buy/p500', 'POST /credits/buy/p1000', 'GET /openapi.json', 'POST /check', 'GET /check', 'POST /notary', 'GET /notary', 'GET /notary/proof', 'POST /report', 'GET /report', 'GET /v1/demo/agent', 'POST /v1/demo/agent/run']);

/** The free tier counts per address, so another website could use up a visitor's free credits. Withholding CORS headers
 *  does not stop that (a plain form-like POST is sent anyway), so the request itself is refused. */
export function foreignPage(h: Record<string, string | string[] | undefined>, allowed: Set<string>): boolean {
  const origin = typeof h.origin === 'string' ? h.origin : undefined;
  if (origin && allowed.has(origin)) return false;
  if (h['sec-fetch-site'] !== undefined) return h['sec-fetch-site'] === 'cross-site';
  if (!origin) return false; // not a browser
  try { return new URL(origin).hostname !== new URL('http://' + h.host).hostname; } catch { return true; } // "null" and the like
}

/** S1-open: the free Shielded trial is in r0's own app only (owner: not through the API, SDK or r0 code yet). A browser
 *  sends Origin or Sec-Fetch-Site; the request must come from r0's page or an allowed app origin. A program can forge
 *  both: this keeps other websites and casual API use out, while the per-address limit and the daily Shielded spend
 *  cap are what bound the cost. */
export function ownAppOnly(h: Record<string, string | string[] | undefined>, allowed: Set<string>): boolean {
  const origin = typeof h.origin === 'string' ? h.origin : undefined;
  if (origin && allowed.has(origin)) return true;
  if (h['sec-fetch-site'] === 'same-origin') return true;
  if (!origin) return false;
  try { return new URL(origin).hostname === new URL('http://' + h.host).hostname; } catch { return false; }
}

export function startHttp(handle: (r: Req) => Promise<Res>, opts: { port: number; host: string; maxBody: number; trustProxy: boolean; corsOrigins?: string[]; sidecars?: Sidecar[] }) {
  const cors = new Set(opts.corsOrigins ?? DEFAULT_CORS);
  const server = http.createServer(async (req, res) => {
    const t0 = Date.now();
    const origin = req.headers.origin;
    // "//" and "/\\" are not URLs. An error thrown here would end the whole process, so it is answered instead.
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://x'); } catch { res.statusCode = 400; res.end(); req.resume(); return; }
    // R0_SIDECAR: a path handed on as it is to another process on this machine (sidecar.ts)
    const side = opts.sidecars?.length ? sidecarFor(opts.sidecars, url.pathname) : undefined;
    if (side) {
      const h: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') h[k] = v;
      proxySidecar(req, res, side, (url.pathname.slice(side.prefix.length) || '/') + url.search, callerIp(h, req.socket.remoteAddress, opts.trustProxy) ?? '');
      log({ event: 'http', route: `${req.method} ${side.prefix}`.slice(0, 40), status: 0, ms: 0 });
      return;
    }
    const open = PUBLIC_ROUTES.has(`${req.method === 'OPTIONS' ? req.headers['access-control-request-method'] : req.method} ${url.pathname}`);
    if (open) res.setHeader('vary', 'origin');
    if (typeof origin === 'string' && (cors.has(origin) || open)) {
      res.setHeader('access-control-allow-origin', cors.has(origin) ? origin : '*');
      res.setHeader('vary', 'origin');
      res.setHeader('access-control-expose-headers', 'payment-required, payment-response');
      if (req.method === 'OPTIONS') {
        res.setHeader('access-control-allow-methods', 'GET, POST');
        res.setHeader('access-control-allow-headers', 'content-type, payment-signature');
        res.setHeader('access-control-max-age', '600');
        res.statusCode = 204; res.end(); req.resume(); return;
      }
    }
    const chunks: Buffer[] = [];
    let size = 0, tooBig = false;
    req.on('data', (c: Buffer) => { size += c.length; if (size > opts.maxBody + 8192) { tooBig = true; req.destroy(); } else chunks.push(c); });
    req.on('end', async () => {
      if (tooBig) return;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
      const ip = callerIp(headers, req.socket.remoteAddress, opts.trustProxy);
      const r: Req = { method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, headers, body: new Uint8Array(Buffer.concat(chunks)), ip, via: 'direct' };
      let out: Res;
      try {
        out = r.path === '/credits/free' && foreignPage(req.headers, cors)
          ? { status: 403, body: { error: "free credits are for r0's own app and for programs, not for other websites" }, headers: { 'content-type': 'application/json' } }
          : r.path === '/credits/shielded-trial' && !ownAppOnly(req.headers, cors)
            ? { status: 403, body: { error: "the free Shielded trial is in r0's app only, for now" }, headers: { 'content-type': 'application/json' } }
            : await handle(r);
      } catch { out = { status: 500, body: { error: 'internal error' }, headers: { 'content-type': 'application/json' } }; }
      res.statusCode = out.status;
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('referrer-policy', 'no-referrer');
      for (const [k, v] of Object.entries(out.headers ?? {})) res.setHeader(k, v);
      if (out.stream) {
        res.setHeader('x-accel-buffering', 'no');
        // The reader stopped or left: leaving the loop tells the source, so the provider can stop writing too.
        try { for await (const c of out.stream) { if (res.destroyed) break; res.write(c); } } catch { /* client gone or upstream error */ }
        res.end();
      } else res.end(Buffer.from(bodyBytes(out)));
      // route + status only: no query strings, no IPs, no bodies
      log({ event: 'http', route: `${r.method} ${r.path}`.slice(0, 40), status: out.status, ms: Date.now() - t0 });
    });
  });
  server.listen(opts.port, opts.host);
  return server;
}
