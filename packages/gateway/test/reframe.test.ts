// Item 59: streamed answers leave the gateway in fixed-size pieces.
import { describe, it, expect } from 'vitest';
import { reframe, paced, flushPieces, PIECE, endsAtEvent, answerClass, type ReframeStats } from '../src/reframe.ts';
import { setLogSink } from '../src/log.ts';
import { E2eeSseDecoder } from '../../attest/src/e2ee.ts';
import { PadStripper, padRecord } from '../../attest/src/ssePad.ts';

const te = new TextEncoder(), td = new TextDecoder();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function* source(parts: (string | number)[]) { for (const x of parts) { if (typeof x === 'number') await sleep(x); else yield te.encode(x); } }
const collect = async (g: AsyncIterable<Uint8Array>) => { const out: Uint8Array[] = []; for await (const c of g) out.push(c); return out; };
const ev = (n: number) => `data: {"encrypted_event":"${'ab'.repeat(n)}"}\n\n`;

describe('fixed-size answer pieces', () => {
  it('SSE: every piece is exactly 512 bytes, through pauses and the end; the events are unchanged', async () => {
    // tokens of different sizes, with a pause longer than the idle flush in the middle
    const parts = [ev(10), ev(70), ev(3), 120, ev(40), ev(200), 'data: [DONE]\n\n'];
    const pieces = await collect(reframe(source(parts), { sse: true, idleMs: 40 }));
    expect(pieces.every((p) => p.length === PIECE)).toBe(true);
    const text = td.decode(Uint8Array.from(pieces.flatMap((p) => [...p])));
    // padding is r0-pad comment records only; r0's stripper gives back the original stream byte for byte
    expect(text.replace(/: r0-pad *\n\n/g, '')).toBe(parts.filter((x) => typeof x === 'string').join(''));
    const st = new PadStripper();
    const back = pieces.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end());
    expect(back).toBe(parts.filter((x) => typeof x === 'string').join(''));
    expect(pieces.length).toBeGreaterThan(1);
  });

  it('an SSE parser sees only the original events (padding records are ignored)', () => {
    const fake = { open: (s: string) => JSON.stringify({ s }) } as any;
    const d = new E2eeSseDecoder(fake);
    const padded = td.decode(Uint8Array.from(flushPieces(te.encode(ev(2)), PIECE, true).flatMap((p) => [...p])));
    expect(padded.length).toBe(PIECE);
    expect(d.push(padded)).toEqual([{ s: 'abab' }]);
  });

  it('pads to a whole number of pieces, needs 10 bytes of room, and never pads a cut event or a non-SSE stream', () => {
    expect(flushPieces(te.encode('x'.repeat(501) + '\n\n'), PIECE, true).map((p) => p.length)).toEqual([512, 512]); // 503 + 10 > 512
    expect(flushPieces(te.encode('x'.repeat(500) + '\n\n'), PIECE, true).map((p) => p.length)).toEqual([512]);
    expect(flushPieces(te.encode('data: {"a"'), PIECE, true).map((p) => p.length)).toEqual([10]); // not at an event boundary
    expect(flushPieces(new Uint8Array(700), PIECE, false).map((p) => p.length)).toEqual([512, 188]);
    expect(flushPieces(new Uint8Array(0), PIECE, true)).toEqual([]);
  });

  it('non-SSE (EHBP): bytes unchanged, all pieces full except possibly the last', async () => {
    const parts = ['a'.repeat(300), 'b'.repeat(900), 'c'.repeat(5)];
    const pieces = await collect(reframe(source(parts), { idleMs: 1000 }));
    expect(pieces.slice(0, -1).every((p) => p.length === PIECE)).toBe(true);
    expect(td.decode(Uint8Array.from(pieces.flatMap((p) => [...p])))).toBe(parts.join(''));
  });

  it('stopping early stops the source', async () => {
    let stopped = false;
    async function* src() { try { for (;;) { yield new Uint8Array(600); await sleep(1); } } finally { stopped = true; } }
    for await (const _ of reframe(src())) break;
    await sleep(10);
    expect(stopped).toBe(true);
  });

  it('the stripper removes only whole padding records at event boundaries, however the bytes are split', () => {
    const stream = ev(3) + td.decode(padRecord(40)) + ev(1) + ': r0-padded is not padding\n\n' + ': keep-alive\n\n' + 'data: : r0-pad  \n\n' + td.decode(padRecord(12)) + 'data: [DONE]\n\n';
    const want = ev(3) + ev(1) + ': r0-padded is not padding\n\n' + ': keep-alive\n\n' + 'data: : r0-pad  \n\n' + 'data: [DONE]\n\n';
    const b = te.encode(stream);
    for (let cut = 0; cut <= b.length; cut++) for (const cut2 of [cut, Math.min(b.length, cut + 7)]) {
      const st = new PadStripper();
      const got = td.decode(st.push(b.slice(0, cut))) + td.decode(st.push(b.slice(cut, cut2))) + td.decode(st.push(b.slice(cut2))) + td.decode(st.end());
      expect(got, `cut ${cut}/${cut2}`).toBe(want);
    }
    // a stream that ends inside something that looks like padding keeps those bytes
    const st = new PadStripper();
    expect(td.decode(st.push(te.encode(': r0-pa'))) + td.decode(st.end())).toBe(': r0-pa');
  });

  it('runs of 3 or more newlines: the gateway pads there and the client strips it (review finding)', async () => {
    for (const nl of ['\n\n\n', '\n\n\n\n\n', '\n\n\n\n']) {
      const parts = [`data: {"a":1}${nl}`, 50, 'x\n', 50, '\n\n', 50, 'data: [DONE]\n\n'];
      const pieces = await collect(reframe(source(parts), { sse: true, idleMs: 20 }));
      expect(pieces.some((p) => td.decode(p).includes(': r0-pad'))).toBe(true); // padding did happen at those runs
      const st = new PadStripper();
      const back = pieces.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end());
      expect(back, JSON.stringify(nl)).toBe(parts.filter((x) => typeof x === 'string').join(''));
    }
  });

  it('a large upstream chunk is cut without quadratic copying, and an upstream error still delivers received bytes', async () => {
    const big = new Uint8Array(4 << 20).fill(0x61);
    const t0 = Date.now();
    const pieces = await collect(reframe((async function* () { yield big; })()));
    expect(pieces.length).toBe((4 << 20) / PIECE);
    expect(Date.now() - t0).toBeLessThan(400);
    const got: Uint8Array[] = [];
    await expect((async () => { for await (const c of reframe((async function* () { yield te.encode('abc'); throw new Error('upstream gone'); })())) got.push(c); })()).rejects.toThrow('upstream gone');
    expect(td.decode(got[0])).toBe('abc');
  });
});

describe('CRLF streams and flush counts (item 63)', () => {
  const crlf = (n: number) => `data: {"encrypted_event":"${'cd'.repeat(n)}"}\r\n\r\n`;

  it('event ends: LF LF and CR LF CR LF (and LF CR LF), not a cut line', () => {
    for (const [s, v] of [['a\n\n', true], ['a\r\n\r\n', true], ['a\n\r\n', true], ['a\r\n', false], ['a\r\r\n', false], ['\n', false], ['a\n\r', false]] as const)
      expect([s, endsAtEvent(te.encode(s))]).toEqual([s, v]);
  });

  it('SSE with CRLF line ends: every piece is 512 bytes and the stripper gives back the stream byte for byte', async () => {
    const parts = [crlf(10), crlf(70), 120, crlf(5), 120, crlf(200), 'data: [DONE]\r\n\r\n'];
    const stats: ReframeStats = { pieces: 0, flushes: 0, padded: 0 };
    const pieces = await collect(reframe(source(parts), { sse: true, idleMs: 40, stats }));
    expect(pieces.every((p) => p.length === PIECE)).toBe(true);
    const st = new PadStripper();
    const back = pieces.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end());
    expect(back).toBe(parts.filter((x) => typeof x === 'string').join(''));
    expect(stats.pieces).toBe(pieces.length);
    expect(stats.flushes).toBe(3); // two pauses and the end
    expect(stats.padded).toBe(3);
  });

  it('the client SSE parser reads padded CRLF events', () => {
    const fake = { open: (s: string) => JSON.stringify({ s }) } as any;
    const d = new E2eeSseDecoder(fake);
    const padded = td.decode(Uint8Array.from(flushPieces(te.encode(crlf(2)), PIECE, true).flatMap((p) => [...p])));
    expect(padded.length).toBe(PIECE);
    expect(d.push(padded)).toEqual([{ s: 'cdcd' }]);
  });

  it('mixed line ends, runs of blank lines and stray CRs strip back exactly, split at every byte', () => {
    const src = 'data: a\r\n\r\n\r\n' + 'data: b\n\r\n' + 'data: c\r\r\n\n' + ': r0-pad   \r\n\r\n';
    const padded = flushPieces(te.encode(src), PIECE, true);
    const all = Uint8Array.from(padded.flatMap((p) => [...p]));
    for (const cut of [1, 3, 7, 64]) {
      const st = new PadStripper(); let out = '';
      for (let i = 0; i < all.length; i += cut) out += td.decode(st.push(all.slice(i, i + cut)));
      expect(out + td.decode(st.end())).toBe(src);
    }
  });

  it('a pause mid-event sends nothing (review 96b); an unpadded flush (client did not ask) is counted but not as padded', async () => {
    const stats: ReframeStats = { pieces: 0, flushes: 0, padded: 0 };
    const ps = await collect(reframe(source(['data: {"a"', 80, '}\n\n']), { sse: true, idleMs: 30, stats }));
    expect(stats).toEqual({ pieces: 8, flushes: 1, padded: 1 }); // one flush (no short piece at the pause), then the 4 KiB class
    expect(ps.every((p) => p.length === PIECE)).toBe(true);
    // complete events before the pause go out; the partial one waits
    const s3: ReframeStats = { pieces: 0, flushes: 0, padded: 0 };
    const ps3 = await collect(reframe(source([ev(3) + 'data: {"b"', 80, '}\n\n']), { sse: true, idleMs: 30, stats: s3 }));
    expect(ps3.every((p) => p.length === PIECE)).toBe(true);
    expect(s3.flushes).toBe(2);
    const st = new PadStripper();
    expect(ps3.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end())).toBe(ev(3) + 'data: {"b"}\n\n');
    const s2: ReframeStats = { pieces: 0, flushes: 0, padded: 0 };
    await collect(reframe(source([ev(3), 80, ev(3)]), { sse: false, idleMs: 30, stats: s2 }));
    expect(s2).toEqual({ pieces: 2, flushes: 2, padded: 0 });
  });

  it('the gateway log line has counts only', async () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(l));
    const { log } = await import('../src/log.ts');
    log({ event: 'stream_pieces', mode: 'sse-pad', count: 4, flushes: 2, padded: 2, sizes: [1, 2] });
    const o = JSON.parse(lines[0]);
    expect(Object.keys(o).sort()).toEqual(['count', 'event', 'flushes', 'mode', 'padded', 't']);
  });
});

describe('steady pace (item 64)', () => {
  const timed = async (g: AsyncIterable<Uint8Array>) => { const t0 = Date.now(); const out: { at: number; n: number; p: Uint8Array }[] = []; for await (const p of g) out.push({ at: Date.now() - t0, n: p.length, p }); return out; };
  const strip = (ps: Uint8Array[]) => { const st = new PadStripper(); return ps.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end()); };

  it('sends the same number of 512-byte pieces every tick, through a long pause, and gives back the stream exactly', async () => {
    const parts = [ev(10), 15, ev(70), 200, ev(3), ev(40), 'data: [DONE]\n\n'];
    const stats: any = { pieces: 0, flushes: 0, padded: 0 };
    const out = await timed(paced(source(parts), { tickMs: 20, perTick: 2, stats }));
    expect(out.every((o) => o.n === PIECE)).toBe(true);
    expect(strip(out.map((o) => o.p))).toBe(parts.filter((x) => typeof x === 'string').join(''));
    // the pause of 200 ms is filled: no gap between pieces much longer than a tick
    const gaps = out.slice(1).map((o, i) => o.at - out[i].at);
    expect(Math.max(...gaps)).toBeLessThan(60);
    expect(stats.ticks).toBeGreaterThan(8);
    expect(stats.padBytes).toBeGreaterThan(0);
    expect(stats.pieces).toBe(out.length);
    expect(out.length).toBeGreaterThanOrEqual(2 * (stats.ticks - 1)); // perTick pieces on every tick but the last
  });

  it('pads from the very start (before the first token), so the time to the first token is hidden too', async () => {
    const out = await timed(paced(source([120, ev(5), 'data: [DONE]\n\n']), { tickMs: 20, perTick: 1 }));
    expect(out[0].at).toBeLessThan(80);
    expect(td.decode(out[0].p).startsWith(': r0-pad')).toBe(true);
    expect(strip(out.map((o) => o.p))).toBe(ev(5) + 'data: [DONE]\n\n');
  });

  it('mid-event it sends only full pieces of data (no padding inside an event)', async () => {
    const out = await timed(paced(source(['data: {"a":"' + 'x'.repeat(1100), 120, '"}\n\n']), { tickMs: 20, perTick: 4 }));
    const text = strip(out.map((o) => o.p));
    expect(text).toBe('data: {"a":"' + 'x'.repeat(1100) + '"}\n\n'); // padding only between events (else it would stay in)
    expect(out.every((o) => o.n === PIECE)).toBe(true);
    // review 96b: while the event is incomplete the ticks are still full (padding before it), not empty
    const byTick = new Map<number, number>();
    for (const o of out) byTick.set(Math.round(o.at / 20), (byTick.get(Math.round(o.at / 20)) ?? 0) + 1);
    expect(Math.max(...byTick.values())).toBeLessThanOrEqual(4 + 1);
  });

  it('after the first padding budget the pace slows once; after the hard budget only data, with a cut record (review 96b)', async () => {
    const stats: any = { pieces: 0, flushes: 0, padded: 0 };
    const out = await timed(paced(source([ev(2), 400, 'data: [DONE]\n\n']), { tickMs: 10, perTick: 4, maxPadBytes: 4 * PIECE, slowPerTick: 1, hardPadBytes: 12 * PIECE, cutMarker: true, stats }));
    expect(stats.slowed).toBe(true);
    expect(stats.capped).toBe(true);
    expect(stats.padBytes).toBeLessThanOrEqual(12 * PIECE);
    expect(out.length).toBe(stats.pieces);
    const st = new PadStripper();
    expect(out.map((o) => td.decode(st.push(o.p))).join('') + td.decode(st.end())).toBe(ev(2) + 'data: [DONE]\n\n');
    expect(st.cut).toBe(true);
    expect(out.filter((o) => td.decode(o.p).startsWith(': r0-pad!'))).toHaveLength(1);
    // without the client asking, no cut record (an older client would keep it as content)
    const s2: any = { pieces: 0, flushes: 0, padded: 0 };
    const out2 = await collect(paced(source([ev(2), 300, 'data: [DONE]\n\n']), { tickMs: 10, perTick: 4, maxPadBytes: 4 * PIECE, slowPerTick: 1, hardPadBytes: 8 * PIECE, stats: s2 }));
    expect(out2.some((p) => td.decode(p).startsWith(': r0-pad!'))).toBe(false);
    expect(s2.capped).toBe(true);
  });

  it('a fast stream is not slowed below perTick pieces per tick, and an upstream error still sends what came, then fails', async () => {
    const big = Array.from({ length: 40 }, () => ev(200));
    const out = await timed(paced(source(big), { tickMs: 10, perTick: 32 }));
    expect(strip(out.map((o) => o.p))).toBe(big.join(''));
    expect(out.every((o) => o.n === PIECE)).toBe(true);
    // the end arrives while every slot of a tick is taken by data: the rest is still padded on the next tick
    const out2 = await timed(paced(source([ev(300) + ev(300) + 'data: [DONE]\n\n']), { tickMs: 10, perTick: 1 }));
    expect(out2.every((o) => o.n === PIECE)).toBe(true);
    async function* bad() { yield te.encode(ev(3)); await sleep(30); throw new Error('upstream gone'); }
    const got: Uint8Array[] = [];
    await expect((async () => { for await (const p of paced(bad(), { tickMs: 10, perTick: 1 })) got.push(p); })()).rejects.toThrow(/upstream gone/);
    expect(strip(got)).toBe(ev(3));
  });

  it('stopping early stops the source', async () => {
    let returned = false;
    const src = { [Symbol.asyncIterator]: () => ({ next: async () => { await sleep(5); return { done: false, value: te.encode(ev(1)) }; }, return: async () => { returned = true; return { done: true, value: undefined }; } }) };
    for await (const _ of paced(src as any, { tickMs: 10, perTick: 1 })) break;
    await sleep(30);
    expect(returned).toBe(true);
  });
});

describe('answer length classes (item 65)', () => {
  const total = (ps: Uint8Array[]) => ps.reduce((a, p) => a + p.length, 0);
  const strip = (ps: Uint8Array[]) => { const st = new PadStripper(); return ps.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end()); };

  it('classes are 4 KiB, 6 KiB, 8 KiB, 12 KiB, ... and never more than 1.5 times the length (above 4 KiB)', () => {
    expect([1, 4096, 4097, 6144, 6145, 8193, 100_000, 1_000_000].map(answerClass)).toEqual([4096, 4096, 6144, 6144, 8192, 12288, 131072, 1048576]);
    for (let n = 4097; n < 5e6; n = Math.ceil(n * 1.13)) { const c = answerClass(n); expect(c).toBeGreaterThanOrEqual(n); expect(c).toBeLessThanOrEqual(n * 1.5); expect(c % PIECE).toBe(0); }
  });

  it('answers of different lengths in one class look the same to the relay (padded SSE, no pace)', async () => {
    const a = await collect(reframe(source([ev(10), 'data: [DONE]\n\n']), { sse: true }));
    const b = await collect(reframe(source([ev(10), ev(300), ev(200), 'data: [DONE]\n\n']), { sse: true }));
    expect(total(a)).toBe(4096);
    expect(total(b)).toBe(4096);
    expect(a.length).toBe(b.length);
    expect(strip(b)).toBe(ev(10) + ev(300) + ev(200) + 'data: [DONE]\n\n');
  });

  it('paced answers end at their class, still at the pace', async () => {
    const parts = [ev(400), ev(400), ev(400), ev(400), ev(400), ev(400), 'data: [DONE]\n\n'];
    const t0 = Date.now(), at: number[] = [], ps: Uint8Array[] = [];
    for await (const p of paced(source(parts), { tickMs: 15, perTick: 2 })) { at.push(Date.now() - t0); ps.push(p); }
    expect(total(ps)).toBe(answerClass(parts.join('').length));
    expect(strip(ps)).toBe(parts.join(''));
    const gaps = at.slice(1).map((x, i) => x - at[i]);
    expect(Math.max(...gaps)).toBeLessThan(60);
  });

  it('no class padding without padding, after an error, or when the stream does not end at an event', async () => {
    expect(total(await collect(reframe(source([ev(10)]), { sse: false })))).toBe(ev(10).length);
    expect(total(await collect(reframe(source(['data: {"a"']), { sse: true })))).toBe(10);
  });
});

describe('pace rate steps (item 65a)', () => {
  it('a stream faster than the pace doubles the rate (at most to maxPerTick) instead of falling behind', async () => {
    const big = Array.from({ length: 60 }, () => ev(250));
    const stats: any = { pieces: 0, flushes: 0, padded: 0 };
    const t0 = Date.now();
    const ps = await collect(paced(source(big), { tickMs: 10, perTick: 4, maxPerTick: 64, stats }));
    expect(stats.rate).toBe(16); // at most two steps per answer (review 96b): 4 -> 8 -> 16
    expect(stats.steps).toBe(2);
    expect(stats.ticks).toBeLessThan(40); // at 2 per tick it would need over 60 ticks
    expect(Date.now() - t0).toBeLessThan(2000);
    const st = new PadStripper();
    expect(ps.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end())).toBe(big.join(''));
  });
  it('a slow stream keeps the starting rate', async () => {
    const stats: any = { pieces: 0, flushes: 0, padded: 0 };
    await collect(paced(source([ev(3), 30, ev(3), 'data: [DONE]\n\n']), { tickMs: 10, perTick: 2, stats }));
    expect(stats.rate).toBe(2);
  });
});

describe('review 65b', () => {
  const total = (ps: Uint8Array[]) => ps.reduce((a, p) => a + p.length, 0);
  const strip = (ps: Uint8Array[]) => { const st = new PadStripper(); return ps.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end()); };
  const ev513 = 'data: ' + 'x'.repeat(505) + '\n\n'; // 513 bytes: one piece, then just "\n" left over
  it('a remainder of just the final line end is padded (reframe and paced): every piece 512, total a class', async () => {
    expect(ev513.length).toBe(513);
    const a = await collect(reframe(source([ev513, 120, 'data: [DONE]\n\n']), { sse: true, idleMs: 40 }));
    expect(a.every((p) => p.length === PIECE)).toBe(true);
    expect(total(a)).toBe(answerClass(total(a)));
    expect(strip(a)).toBe(ev513 + 'data: [DONE]\n\n');
    const b = await collect(paced(source([ev513, 60, 'data: [DONE]\n\n']), { tickMs: 15, perTick: 1 }));
    expect(b.every((p) => p.length === PIECE)).toBe(true);
    expect(total(b)).toBe(answerClass(total(b)));
    expect(strip(b)).toBe(ev513 + 'data: [DONE]\n\n');
    const crlf = 'data: ' + 'x'.repeat(504) + '\r\n\r\n'; // 514: "\r\n" left over
    const c = await collect(reframe(source([crlf]), { sse: true }));
    expect(c.every((p) => p.length === PIECE)).toBe(true);
    expect(strip(c)).toBe(crlf);
  });
  it('length class padding stays within the padding cap', async () => {
    const stats: any = { pieces: 0, flushes: 0, padded: 0 };
    const out = await collect(paced(source([ev(2), 200, 'data: [DONE]\n\n']), { tickMs: 10, perTick: 4, maxPadBytes: 9 * PIECE, hardPadBytes: 9 * PIECE, stats }));
    expect(stats.padBytes).toBeLessThanOrEqual(9 * PIECE);
    expect(total(out)).toBeLessThanOrEqual(11 * PIECE); // two pieces of data, at most 9 of padding (class included)
    expect(strip(out)).toBe(ev(2) + 'data: [DONE]\n\n');
  });
});

describe('review 96b: pace details', () => {
  const strip = (ps: Uint8Array[]) => { const st = new PadStripper(); return ps.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end()); };
  it('an event split across reads 300 ms apart: every tick still carries perTick pieces', async () => {
    const half = ev(100);
    const parts = [half.slice(0, 120), 300, half.slice(120), 'data: [DONE]\n\n'];
    const t0 = Date.now(); const at: number[] = []; const ps: Uint8Array[] = [];
    for await (const p of paced(source(parts), { tickMs: 20, perTick: 2 })) { at.push(Date.now() - t0); ps.push(p); }
    expect(strip(ps)).toBe(half + 'data: [DONE]\n\n');
    const gaps = at.slice(1).map((x, i) => x - at[i]);
    expect(Math.max(...gaps)).toBeLessThan(60); // no empty ticks while the event is incomplete
  });
  it('the end tick is full: class padding starts in the same tick', async () => {
    // pieces of one tick come out together; a new tick starts after a gap. Grouping by gaps, not by fixed 25 ms
    // buckets of the wall clock: under a loaded build a tick could straddle a bucket edge and look split.
    const at: number[] = [];
    for await (const _ of paced(source([ev(3), 'data: [DONE]\n\n']), { tickMs: 25, perTick: 4 })) at.push(performance.now());
    const ticks: number[] = [];
    at.forEach((t, i) => { if (i === 0 || t - at[i - 1] > 12) ticks.push(1); else ticks[ticks.length - 1]++; });
    expect(ticks).toEqual([4, 4]); // 8 pieces = 4096 bytes, two full ticks
  });
  it('the pad stripper holds at most a few KiB of padding-like bytes (review 96c)', () => {
    const st = new PadStripper();
    const big = te.encode(': r0-pad' + ' '.repeat(10_000));
    const out = st.push(big);
    expect(out.length).toBeGreaterThan(5000); // passed on as content, not held without limit
  });
});


describe('U-speed2: Standard pace', () => {
  const strip = (ps: Uint8Array[]) => { const st = new PadStripper(); return ps.map((p) => td.decode(st.push(p))).join('') + td.decode(st.end()); };
  // pieces of one tick come out together; ticks are told apart by the gaps between them (not by wall-clock buckets)
  const ticksOf = async (g: AsyncIterable<Uint8Array>, gap = 12) => {
    const at: number[] = [], ps: Uint8Array[] = [];
    for await (const p of g) { at.push(performance.now()); ps.push(p); }
    const ticks: number[] = [];
    at.forEach((t, i) => { if (i === 0 || t - at[i - 1] > gap) ticks.push(1); else ticks[ticks.length - 1]++; });
    return { ticks, ps, at };
  };
  it('everything that waits goes out in the next tick, as a power-of-two block; the stream comes back exactly', async () => {
    const big = Array.from({ length: 60 }, () => ev(250)); // about 32 KB at once, far more than one tick's 2 pieces
    const stats: any = { pieces: 0, flushes: 0, padded: 0 };
    const { ticks, ps } = await ticksOf(paced(source([...big, 'data: [DONE]\n\n']), { standard: true, tickMs: 30, perTick: 2, stats }));
    expect(strip(ps)).toBe([...big, 'data: [DONE]\n\n'].join(''));
    expect(ps.every((p) => p.length === PIECE)).toBe(true);
    expect(stats.steps).toBe(0); // no rate steps: blocks instead
    for (const n of ticks.slice(0, -1)) expect(n >= 2 && (n & (n - 1)) === 0).toBe(true); // 2, 4, 8, ... pieces
    expect(ticks.length).toBeLessThanOrEqual(4); // Strict at 2 per tick would need over 30 ticks
    expect(ps.length * PIECE).toBe(answerClass(ps.length * PIECE)); // still ends at a length class
  });
  it('text is never more than about one tick behind a fast model', async () => {
    const sentAt: number[] = [];
    async function* model() { for (let i = 0; i < 80; i++) { await sleep(3); sentAt.push(performance.now()); yield te.encode(`data: {"i":${i},"x":"${'a'.repeat(400)}"}\n\n`); } }
    let buf = '', seen = 0; const lag: number[] = [];
    for await (const p of paced(model(), { standard: true, tickMs: 25, perTick: 2 })) {
      buf += td.decode(p);
      for (const m of buf.matchAll(/"i":(\d+)/g)) { const i = Number(m[1]); if (i >= seen) { lag.push(performance.now() - sentAt[i]); seen = i + 1; } }
      buf = buf.slice(-20);
    }
    expect(seen).toBe(80);
    expect(Math.max(...lag)).toBeLessThan(25 * 3); // one tick, plus timer slack under a loaded build
  });
  it('the length padding goes out at once when the answer ends (Strict sends it at the pace)', async () => {
    const run = async (standard: boolean) => {
      const t0 = performance.now(); let last = 0, n = 0;
      for await (const _ of paced(source([ev(3), 'data: [DONE]\n\n']), { standard, tickMs: 20, perTick: 1 })) { last = performance.now(); n++; }
      return { ms: last - t0, n };
    };
    const s = await run(true), strict = await run(false);
    expect(s.n * PIECE).toBe(answerClass(s.n * PIECE));
    expect(s.n).toBe(strict.n); // same bytes for the relay
    expect(strict.ms - s.ms).toBeGreaterThan(60); // Strict: one piece per 20 ms tick for the 8 pieces
  });
});
