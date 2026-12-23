// r0's own Oblivious HTTP gateway (outer layer). The relay forwards opaque blobs here without the client IP.
// Inside is a Binary HTTP request for one of the gateway's routes (chat, attestation proxy, receipts...).
// For /v1/chat the body of that inner request is itself encrypted to the enclave, so r0 sees only metadata.
import { generateServerKey, generateXWingServerKey, decapsulateRequest, parsePfsHeader, PFS_HEADER, type ServerKey } from '../../attest/src/ohttp.ts';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { decodeRequest, encodeResponse, padToBucket, encodeStreamHead, encodeStreamChunk, encodeStreamEnd } from '../../attest/src/bhttp.ts';
import { enc } from '../../attest/src/bytes.ts';
import type { Handler, Req, Res } from './types.ts';
import fs from 'node:fs';
import { hexToBytes, bytesToHex } from '../../attest/src/bytes.ts';
import { reframe, paced, type ReframeStats } from './reframe.ts';
import { log } from './log.ts';

export type GatewayKey = ServerKey & { /** hybrid post-quantum (X-Wing) key, id 2 */ pq: ServerKey };

/** The classic X25519 key (id 1, unchanged so existing clients keep working) and an X-Wing key (id 2),
 *  both derived from one secret seed; the X-Wing seed is domain-separated with HKDF. */
export async function loadOrCreateGatewayKey(file?: string): Promise<GatewayKey> {
  let seed: Uint8Array;
  if (file && fs.existsSync(file)) seed = hexToBytes(fs.readFileSync(file, 'utf8').trim());
  else {
    seed = crypto.getRandomValues(new Uint8Array(32));
    if (file) fs.writeFileSync(file, bytesToHex(seed), { mode: 0o600 });
  }
  const pqSeed = expand(sha256, extract(sha256, seed, enc.encode('r0 gateway ohttp')), enc.encode('x-wing key v1'), 32);
  return Object.assign(await generateServerKey(1, seed), { pq: generateXWingServerKey(2, pqSeed) });
}

/** Every key the gateway accepts, hybrid first. */
export const gatewayKeys = (k: ServerKey & { pq?: ServerKey }): ServerKey[] => (k.pq ? [k.pq, k] : [k]);

export function bodyBytes(r: Res): Uint8Array {
  if (r.body === undefined) return new Uint8Array();
  if (r.body instanceof Uint8Array) return r.body;
  if (typeof r.body === 'string') return enc.encode(r.body);
  return enc.encode(JSON.stringify(r.body));
}

/** RFC 9458 section 5.3: problem type for a request to a key the gateway does not have (unknown or expired). */
export const OHTTP_KEY_PROBLEM = 'https://iana.org/assignments/http-problem-types#ohttp-key';

export class PfsKeyError extends Error {}

/** Returns the chunked encapsulated response stream; pfs: sealed to the client's OHTTP-PFS key (item 84). */
export async function handleOhttp(key: ServerKey[] | (ServerKey & { pq?: ServerKey }), blob: Uint8Array, inner: Handler): Promise<{ stream: AsyncIterable<Uint8Array>; pfs: boolean }> {
  const srv = await decapsulateRequest(Array.isArray(key) ? key : gatewayKeys(key), blob, true);
  const br = decodeRequest(srv.request);
  const url = new URL(br.path, 'http://inner');
  const req: Req = {
    method: br.method.toUpperCase(), path: url.pathname, query: url.searchParams,
    headers: Object.fromEntries(br.headers.map(([k, v]) => [k.toLowerCase(), v])), body: br.body, via: 'ohttp',
  };
  // draft-schinazi-httpbis-ohttp-pfs-01: the answer is sealed to the client's fresh key, so a later theft of the
  // gateway key does not open it. A malformed key stops the request before any handler runs.
  const pfsRaw = req.headers[PFS_HEADER];
  let pkC: Uint8Array | undefined;
  if (pfsRaw !== undefined) { try { pkC = parsePfsHeader(pfsRaw, srv.kemId); } catch (e) { throw new PfsKeyError(String((e as Error).message)); } }
  delete req.headers[PFS_HEADER];
  // Review 85a: set up the answer's sealing before any handler runs, so an unusable key (for example a low-order
  // X25519 point) is refused before an upstream call is made and charged.
  let sealer: Awaited<ReturnType<typeof srv.chunkedSealer>>;
  try { sealer = pkC ? await srv.pfsSealer(pkC) : await srv.chunkedSealer(); } catch (e) { throw new PfsKeyError(String((e as Error).message)); }
  let res: Res;
  try { res = await inner(req); } catch { res = { status: 500, body: { error: 'internal error' }, headers: { 'content-type': 'application/json' } }; }
  // Fixed-size pieces: the relay must not learn token sizes or boundaries from chunk sizes (reframe.ts). Padding
  // and the steady pace (item 64) only when the client asked and the answer is a server-sent event stream.
  const sse = !!res.stream && req.headers['x-r0-pad'] === '1' && /text\/event-stream/i.test(String(res.headers?.['content-type'] ?? ''));
  const pace = sse && (req.headers['x-r0-pace'] === '1' || req.headers['x-r0-pace'] === '2');
  const cutMarker = req.headers['x-r0-pace'] === '2'; // review 96b: this client understands the cut record
  const standard = pace && req.headers['x-r0-pace-mode'] === 'standard'; // U-speed2: absent or anything else: Strict
  const headers = Object.entries({ 'content-type': 'application/json', ...(res.headers ?? {}), ...(pace ? { 'x-r0-paced': standard ? 'standard' : '1' } : {}) });
  const stream = (async function* () {
    yield sealer.first;
    yield sealer.chunk(encodeStreamHead(res.status, headers));
    if (res.stream) {
      const stats: ReframeStats = { pieces: 0, flushes: 0, padded: 0 };
      try {
        const pieces = pace ? paced(res.stream, { stats, cutMarker, standard }) : reframe(res.stream, { sse, stats });
        for await (const c of pieces) if (c.length) yield sealer.chunk(encodeStreamChunk(c));
      } finally {
        // Counts only, no sizes or timing (item 63): shows whether real provider streams get padded at their pauses.
        log({ event: 'stream_pieces', mode: pace ? (standard ? 'sse-pace-std' : 'sse-pace') : sse ? 'sse-pad' : 'plain', count: stats.pieces, flushes: stats.flushes, padded: stats.padded, rate: (stats as { rate?: number }).rate, capped: (stats as { capped?: boolean }).capped || undefined, slowed: (stats as { slowed?: boolean }).slowed || undefined });
      }
    } else {
      const b = bodyBytes(res);
      if (b.length) yield sealer.chunk(encodeStreamChunk(b));
    }
    yield sealer.chunk(encodeStreamEnd(), true);
  })();
  return { stream, pfs: !!pkC };
}

/** Most a plain (RFC 9458, non-chunked) answer may hold once collected; a streamed answer over it is cut off with 502. */
export const PLAIN_MAX = 8 * 1024 * 1024;

/** Item 125: plain RFC 9458 Oblivious HTTP (message/ohttp-req -> message/ohttp-res), for standard relays that do not
 *  pass the chunked draft. The whole answer is collected and sealed at once (a streamed answer arrives at the end),
 *  padded with zeros to the same size classes as requests (RFC 9292 section 3.8), so the relay sees one size class
 *  and one moment. No forward-secrecy extension: draft-schinazi-httpbis-ohttp-pfs is defined for chunked messages,
 *  so a request that asks for it here is refused rather than answered without it. */
export async function handleOhttpPlain(key: ServerKey[] | (ServerKey & { pq?: ServerKey }), blob: Uint8Array, inner: Handler): Promise<Uint8Array> {
  const srv = await decapsulateRequest(Array.isArray(key) ? key : gatewayKeys(key), blob, false);
  const br = decodeRequest(srv.request);
  const url = new URL(br.path, 'http://inner');
  const req: Req = {
    method: br.method.toUpperCase(), path: url.pathname, query: url.searchParams,
    headers: Object.fromEntries(br.headers.map(([k, v]) => [k.toLowerCase(), v])), body: br.body, via: 'ohttp',
  };
  if (req.headers[PFS_HEADER] !== undefined) throw new PfsKeyError('forward secrecy (ohttp-pfs) needs chunked OHTTP');
  let res: Res;
  try { res = await inner(req); } catch { res = { status: 500, body: { error: 'internal error' }, headers: { 'content-type': 'application/json' } }; }
  let body: Uint8Array;
  if (res.stream) {
    const parts: Uint8Array[] = []; let n = 0, over = false, broke = false;
    // Review 127: an upstream failure mid-stream becomes a sealed 502 too, never a cleartext error the relay can read.
    try { for await (const c of res.stream) { n += c.length; if (n > PLAIN_MAX) { over = true; break; } parts.push(c); } } catch { broke = true; }
    if (over || broke) { res = { status: 502, headers: { 'content-type': 'application/json' } }; body = enc.encode(JSON.stringify({ error: over ? 'answer too large for plain OHTTP (credits for it are spent); use chunked OHTTP' : 'the answer stream failed' })); }
    else { body = new Uint8Array(n); let o = 0; for (const p of parts) { body.set(p, o); o += p.length; } }
  } else body = bodyBytes(res);
  const headers = Object.entries({ 'content-type': 'application/json', ...(res.headers ?? {}) }).map(([k, v]) => [k, String(v)] as [string, string]);
  return srv.sealResponse(padToBucket(encodeResponse({ status: res.status, headers, body }), PLAIN_MAX + 65536));
}
