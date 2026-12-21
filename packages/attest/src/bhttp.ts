// Minimal Binary HTTP (RFC 9292): known-length request encoding, response decoding (known + indeterminate length).
import { concat, enc, dec } from './bytes.ts';

export function encodeVarint(n: number): Uint8Array {
  if (n < 0x40) return Uint8Array.of(n);
  if (n < 0x4000) return Uint8Array.of(0x40 | (n >> 8), n & 0xff);
  if (n < 0x40000000) return Uint8Array.of(0x80 | (n >>> 24), (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
  const hi = Math.floor(n / 2 ** 32), lo = n >>> 0;
  return Uint8Array.of(0xc0 | (hi >>> 24), (hi >> 16) & 0xff, (hi >> 8) & 0xff, hi & 0xff,
    lo >>> 24, (lo >> 16) & 0xff, (lo >> 8) & 0xff, lo & 0xff);
}

export class Reader {
  o = 0;
  constructor(public b: Uint8Array) {}
  get left() { return this.b.length - this.o; }
  varint(): number {
    if (this.left < 1) throw new Error('bhttp: truncated');
    const first = this.b[this.o];
    const len = 1 << (first >> 6);
    if (this.left < len) throw new Error('bhttp: truncated varint');
    let v = first & 0x3f;
    for (let i = 1; i < len; i++) v = v * 256 + this.b[this.o + i];
    this.o += len;
    return v;
  }
  bytes(n: number): Uint8Array {
    if (this.left < n) throw new Error('bhttp: truncated field');
    const out = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return out;
  }
  lp(): Uint8Array { return this.bytes(this.varint()); }
}

const lp = (b: Uint8Array) => concat(encodeVarint(b.length), b);
const lps = (s: string) => lp(enc.encode(s));

export interface BRequest { method: string; scheme: string; authority: string; path: string; headers: [string, string][]; body: Uint8Array }
export interface BResponse { status: number; headers: [string, string][]; body: Uint8Array }

function encFields(h: [string, string][]): Uint8Array {
  return lp(concat(...h.map(([k, v]) => concat(lps(k.toLowerCase()), lps(v)))));
}

export function encodeRequest(r: BRequest): Uint8Array {
  return concat(encodeVarint(0), lps(r.method), lps(r.scheme), lps(r.authority), lps(r.path),
    encFields(r.headers), lp(r.body), encodeVarint(0));
}

/** Request sizes the relay may see: powers of two from 1 KiB to 1 MiB, then steps of 128 KiB. Above `max` (the
 *  gateway's limit) a message is not padded further, so padding never makes a request too large. */
export function sizeBucket(n: number, max = 1_500_000): number {
  let b = 1024;
  while (b < n && b < 1 << 20) b *= 2;
  if (b < n) b = Math.ceil(n / (1 << 17)) * (1 << 17);
  return b > max ? Math.max(n, max) : b;
}

/** Pads an encoded message with zeros up to its size bucket (RFC 9292 section 3.8). */
export function padToBucket(m: Uint8Array, max?: number): Uint8Array {
  const n = sizeBucket(m.length, max);
  if (n <= m.length) return m;
  const out = new Uint8Array(n);
  out.set(m);
  return out;
}

export function encodeResponse(r: BResponse): Uint8Array {
  return concat(encodeVarint(1), encodeVarint(r.status), encFields(r.headers), lp(r.body), encodeVarint(0));
}

function readKnownFields(rd: Reader): [string, string][] {
  const f = new Reader(rd.lp());
  const out: [string, string][] = [];
  while (f.left > 0) out.push([dec.decode(f.lp()), dec.decode(f.lp())]);
  return out;
}

function readIndetFields(rd: Reader): [string, string][] {
  const out: [string, string][] = [];
  for (;;) {
    const n = rd.varint();
    if (n === 0) return out;
    const k = dec.decode(rd.bytes(n));
    out.push([k, dec.decode(rd.lp())]);
  }
}

export function decodeRequest(b: Uint8Array): BRequest {
  const rd = new Reader(b);
  const fi = rd.varint();
  if (fi !== 0) throw new Error('bhttp: only known-length requests supported');
  const s = () => dec.decode(rd.lp());
  const method = s(), scheme = s(), authority = s(), path = s();
  // RFC 9292 section 3.8: a message may be truncated after any section; missing sections are empty (item 125: the
  // RFC 9458 example request ends after its control data).
  const headers = rd.left > 0 ? readKnownFields(rd) : [];
  const body = rd.left > 0 ? rd.lp() : new Uint8Array();
  if (rd.left > 0) rd.lp(); // trailer field section (r0 sends it empty)
  // Anything after the message is padding (RFC 9292 section 3.8) and must be zeros.
  for (let i = rd.o; i < b.length; i++) if (b[i] !== 0) throw new Error('bhttp: bad padding');
  return { method, scheme, authority, path, headers, body };
}

export function decodeResponse(b: Uint8Array): BResponse {
  const rd = new Reader(b);
  const fi = rd.varint();
  if (fi !== 1 && fi !== 3) throw new Error(`bhttp: not a response (framing ${fi})`);
  const known = fi === 1;
  let status = rd.varint();
  while (status >= 100 && status < 200) { // skip informational responses
    known ? readKnownFields(rd) : readIndetFields(rd);
    status = rd.varint();
  }
  const headers = rd.left === 0 ? [] : known ? readKnownFields(rd) : readIndetFields(rd); // truncated (RFC 9292 3.8)
  let body: Uint8Array;
  if (known) body = rd.left > 0 ? rd.lp() : new Uint8Array();
  else {
    const chunks: Uint8Array[] = [];
    while (rd.left > 0) { const c = rd.lp(); if (c.length === 0) break; chunks.push(c); }
    body = concat(...chunks);
  }
  return { status, headers, body };
}

// ---- indeterminate-length (streaming) responses, RFC 9292 framing indicator 3 ----

export function encodeStreamHead(status: number, headers: [string, string][]): Uint8Array {
  const f = headers.map(([k, v]) => concat(lps(k.toLowerCase()), lps(v)));
  return concat(encodeVarint(3), encodeVarint(status), ...f, encodeVarint(0));
}
export function encodeStreamChunk(b: Uint8Array): Uint8Array { return b.length ? lp(b) : new Uint8Array(); }
export function encodeStreamEnd(): Uint8Array { return Uint8Array.of(0, 0); } // end of content + empty trailers

/** Incremental decoder: feed bytes, receive head once and body chunks as they complete. */
export class StreamResponseDecoder {
  private buf: Uint8Array = new Uint8Array();
  private stage: 'head' | 'body' | 'done' = 'head';
  status = 0;
  headers: [string, string][] = [];
  push(data: Uint8Array): Uint8Array[] {
    this.buf = concat(this.buf, data);
    const out: Uint8Array[] = [];
    for (;;) {
      const rd = new Reader(this.buf);
      try {
        if (this.stage === 'head') {
          const fi = rd.varint();
          if (fi === 1) { // known-length response delivered whole
            const r = decodeResponse(this.buf);
            this.status = r.status; this.headers = r.headers; this.stage = 'done'; this.buf = new Uint8Array();
            if (r.body.length) out.push(r.body);
            return out;
          }
          if (fi !== 3) throw new Error('bhttp: unexpected framing ' + fi);
          let st = rd.varint();
          while (st >= 100 && st < 200) { readIndetFields(rd); st = rd.varint(); }
          const h = readIndetFields(rd);
          this.status = st; this.headers = h; this.stage = 'body';
        } else if (this.stage === 'body') {
          const c = rd.lp();
          if (c.length === 0) { this.stage = 'done'; this.buf = this.buf.subarray(rd.o); return out; }
          out.push(c.slice());
        } else return out;
        this.buf = this.buf.subarray(rd.o);
      } catch (e: any) {
        if (/truncated/.test(e.message)) return out; // need more bytes
        throw e;
      }
    }
  }
  get done() { return this.stage === 'done'; }
}
