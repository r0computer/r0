import type { Req, Res } from '../src/types.ts';
import { bodyBytes } from '../src/ohttpLayer.ts';

/** fetch() implementation that calls the in-process app (no network), as a direct client with a fixed IP. */
export function inProcessFetch(handle: (r: Req) => Promise<Res>, ip = '203.0.113.7'): typeof fetch {
  return (async (input: any, init: any = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, 'http://gw');
    const body = init.body ? new Uint8Array(init.body instanceof Uint8Array ? init.body : new TextEncoder().encode(String(init.body))) : new Uint8Array();
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = String(v);
    const res = await handle({ method: init.method ?? 'GET', path: url.pathname.replace(/^\/api/, ''), query: url.searchParams, headers, body, ip, via: 'direct' });
    const stream = res.stream ? new ReadableStream({ async start(c) { for await (const x of res.stream!) c.enqueue(x); c.close(); } }) : bodyBytes(res);
    return new Response(stream as any, { status: res.status, headers: res.headers });
  }) as any;
}

/** X-402known: a complete EIP-3009 authorization for `accepted` (payee, exact amount, open time window); the gateway
 *  checks these signed values itself before any facilitator call. */
const VALID_BEFORE = String(Math.floor(Date.now() / 1000) + 850);
export function fullAuth(accepted: { payTo: string; amount: string }, a: { from?: string; nonce?: string } = {}) {
  // a window fixed when the tests load (not "now" per call), so the same authorization built twice is the same header
  // byte for byte; SEC-self: inside the gateway's limit (maxTimeoutSeconds 300 + 600 s slack) for 14 minutes
  return { from: a.from ?? '0x' + '22'.repeat(20), to: accepted.payTo, value: accepted.amount, validAfter: '0', validBefore: VALID_BEFORE,
    nonce: a.nonce ?? '0x' + [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('') };
}
