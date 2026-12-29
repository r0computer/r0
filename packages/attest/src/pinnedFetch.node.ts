// PHALA-relay2 (Node only): HTTPS to the enclave relay's pass-through port, where TLS ends inside the enclave. The
// certificate is self-signed, so no authority vouches for it; instead every connection is opened first, its public
// key hashed (SHA-256 of the SPKI DER), and only then is the request written on it:
//   - before the check: the key is recorded (`seen`) and only GET /attestation may be sent (it carries just a nonce);
//   - after the check: `pin` holds the key the quote named; a connection with any other key is closed before a byte of
//     the request is written, and the request fails with "another TLS key".
// A fetch-like function, so the OHTTP client and the relay check can use it in place of fetch.
import tls from 'node:tls';
import https from 'node:https';
import { Readable } from 'node:stream';
import { X509Certificate, createHash } from 'node:crypto';

export const OTHER_KEY = "The relay's connection used another TLS key than the one in its checked quote, so nothing was sent.";

export interface PinnedTls {
  fetch: typeof fetch;
  /** The key of the last connection made (hex), for the check. */
  seen(): string | undefined;
  /** Set after the check passed; from then on every connection must show this key. */
  pin(key: string | undefined): void;
  pinned(): string | undefined;
  /** Requests written on a connection (for tests: nothing is written on a refused one). */
  sent: number;
}

const keyOf = (s: tls.TLSSocket) => {
  const c = s.getPeerCertificate(false);
  if (!c?.raw) return undefined;
  return createHash('sha256').update(new X509Certificate(c.raw).publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
};

/** `connectHost`: tests only, to reach a local relay under another name. */
export function pinnedTls(o: { timeoutMs?: number; connectHost?: string } = {}): PinnedTls {
  let seen: string | undefined, pinned: string | undefined;
  const state: PinnedTls = {
    seen: () => seen,
    pin: (k) => { pinned = k; },
    pinned: () => pinned,
    sent: 0,
    fetch: (async (input: any, init: RequestInit = {}) => {
      const u = new URL(String(input instanceof Request ? input.url : input));
      if (u.protocol !== 'https:') throw new Error('the enclave relay\'s pass-through port is https only');
      if (!pinned && !(u.pathname === '/attestation' && (init.method ?? 'GET') === 'GET')) throw new Error('the enclave relay was not checked yet, so nothing was sent');
      const host = u.hostname, port = Number(u.port || 443);
      const signal = init.signal ?? undefined;
      // 1) the connection, and its key, before anything is written
      const sock = await new Promise<tls.TLSSocket>((ok, fail) => {
        const s = tls.connect({ host: o.connectHost ?? host, port, servername: /^[\d.]+$|:/.test(host) ? undefined : host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: false, minVersion: 'TLSv1.3' }, () => ok(s));
        s.setTimeout(o.timeoutMs ?? 15_000, () => s.destroy(new Error('timed out')));
        s.once('error', fail);
        signal?.addEventListener('abort', () => s.destroy(new Error('aborted')), { once: true });
      });
      const k = keyOf(sock);
      seen = k;
      if (pinned && k !== pinned) { sock.destroy(); throw Object.assign(new Error(OTHER_KEY), { notSent: true }); }
      sock.setTimeout(0);
      // 2) the request, on that connection only
      const headers: Record<string, string> = {};
      new Headers(init.headers ?? {}).forEach((v, n) => { headers[n] = v; });
      const body = init.body == null ? undefined : typeof init.body === 'string' ? Buffer.from(init.body) : Buffer.from(init.body as Uint8Array);
      if (body) headers['content-length'] = String(body.length);
      return await new Promise<Response>((ok, fail) => {
        const req = https.request({ method: init.method ?? 'GET', host, port, path: u.pathname + u.search, headers, createConnection: () => sock, agent: undefined }, (res) => {
          const h = new Headers();
          for (const [n, v] of Object.entries(res.headers)) if (v !== undefined) h.set(n, Array.isArray(v) ? v.join(', ') : v);
          const status = res.statusCode ?? 502;
          const stream = [204, 304].includes(status) ? null : Readable.toWeb(res) as ReadableStream;
          ok(new Response(stream, { status, headers: h }));
        });
        state.sent++;
        req.once('error', fail);
        signal?.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
        req.end(body);
      });
    }) as typeof fetch,
  };
  return state;
}
