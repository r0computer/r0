// Re-frames a streamed answer into fixed-size pieces before it is sealed into OHTTP chunks (item 59), so a relay sees
// neither token boundaries nor token sizes ("What Was Your Prompt?", USENIX Security 2024, read answers from them).
// Full pieces go out as soon as they fill. When the stream pauses (idle) or ends, the rest goes out; for server-sent
// events, when the client asked for it, that rest ends at an event boundary and is padded with an SSE comment record
// (": r0-pad ...", ignored by every SSE parser and removed by r0's client before hashing) up to a whole piece. Other
// streams (EHBP), and clients that did not ask, get no padding. SSE with CRLF line ends is padded too (item 63), so only their pauses and last piece may be short.
import { concat } from '../../attest/src/bytes.ts';
import { padRecord, cutRecord, PAD_MARK, answerClass } from '../../attest/src/ssePad.ts';

export const PIECE = 512;
const IDLE = Symbol('idle');
const LF = 0x0a, CR = 0x0d;

/** The buffer ends an SSE event: LF LF, or CR LF CR LF (item 63; also LF CR LF). Same rule as PadStripper. */
export const endsAtEvent = (b: Uint8Array) => {
  const n = b.length;
  if (n < 2 || b[n - 1] !== LF) return false;
  return b[n - 2] === LF || (n >= 3 && b[n - 2] === CR && b[n - 3] === LF);
};
const MIN_PAD = PAD_MARK.length + 2;

/** The bytes to send for a flush: padded to a multiple of `size` when that keeps SSE intact. Pure (tested).
 *  `atEvent`: whether the stream so far ends at an event boundary. Callers that know more of the stream than `buf`
 *  pass it (a remainder of just "\n" after a piece ending in "\n" is a boundary; review 65b). */
export function flushPieces(buf: Uint8Array, size: number, sse: boolean, atEvent = endsAtEvent(buf)): Uint8Array[] {
  if (!buf.length) return [];
  let out = buf;
  if (sse && atEvent) {
    const total = Math.ceil((buf.length + MIN_PAD) / size) * size;
    out = concat(buf, padRecord(total - buf.length));
  }
  const pieces: Uint8Array[] = [];
  for (let i = 0; i < out.length; i += size) pieces.push(out.slice(i, i + size));
  return pieces;
}

/** Counts only (item 63): how many pieces went out, how many flushes (pause or end) and how many of those were padded. */
export interface ReframeStats { pieces: number; flushes: number; padded: number }

export { answerClass }; // shared with the client, which checks the class itself (review 65b)
const tailOf = (tail: Uint8Array, add: Uint8Array) => (add.length >= 3 ? add.slice(-3) : concat(tail, add).slice(-3));

export async function* reframe(src: AsyncIterable<Uint8Array>, o: { size?: number; idleMs?: number; sse?: boolean; stats?: ReframeStats } = {}): AsyncGenerator<Uint8Array> {
  const size = o.size ?? PIECE, idleMs = o.idleMs ?? 60, sse = !!o.sse;
  const st = o.stats ?? { pieces: 0, flushes: 0, padded: 0 };
  let sent = 0, tail: Uint8Array = new Uint8Array(0);
  const flush = (pad: boolean) => {
    const at = endsAtEvent(tail);
    const p = flushPieces(buf, size, pad, at);
    if (p.length) { st.flushes++; st.pieces += p.length; if (pad && at) st.padded++; }
    for (const x of p) sent += x.length;
    return p;
  };
  const it = src[Symbol.asyncIterator]();
  let buf: Uint8Array = new Uint8Array(0);
  let next: Promise<IteratorResult<Uint8Array>> | undefined;
  let failed: unknown;
  let idleWait = false; // a partial event is held: wait for more data instead of idling again
  try {
    for (;;) {
      next ??= it.next().catch((e) => { failed = e; return { done: true, value: undefined } as IteratorResult<Uint8Array>; });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const r = buf.length && !idleWait
        ? await Promise.race([next, new Promise<typeof IDLE>((res) => { timer = setTimeout(() => res(IDLE), idleMs); })])
        : await next;
      if (timer) clearTimeout(timer);
      if (r === IDLE) {
        // Review 96b: padded SSE goes out only up to an event boundary. A pause mid-event keeps the partial event (the
        // client cannot use it before it is complete anyway), so no short, exactly sized piece shows the pause.
        if (sse && !endsAtEvent(tail)) {
          const b = boundariesIn(new Uint8Array(0), buf, 0);
          const cut = b.length ? b[b.length - 1] : 0;
          if (cut) { const rest = buf.slice(cut); buf = buf.slice(0, cut); const t = tail; tail = buf.slice(-3); yield* flush(true); buf = rest; tail = t; }
          else idleWait = true;
          continue;
        }
        yield* flush(sse); buf = new Uint8Array(0); continue;
      }
      idleWait = false;
      next = undefined;
      if (r.done) {
        // On an upstream error the bytes already received still go out (unpadded), then the error.
        yield* flush(sse && !failed);
        if (failed) throw failed;
        // Length class (item 65): only for padded SSE that ended at an event boundary (then `sent` is whole pieces).
        if (sse && (!tail.length || endsAtEvent(tail)) && sent % size === 0)
          for (const end = answerClass(sent); sent < end; sent += size) { st.pieces++; yield padRecord(size); }
        return;
      }
      if (!r.value?.length) continue;
      buf = buf.length ? concat(buf, r.value) : r.value;
      tail = tailOf(tail, r.value);
      let o = 0; // walk an offset: one copy per piece, not per remainder
      for (; buf.length - o >= size; o += size) { st.pieces++; sent += size; yield buf.slice(o, o + size); }
      buf = o ? buf.slice(o) : buf;
    }
  } finally {
    // The consumer stopped early (or the stream ended): tell the source, without waiting on a read still in flight.
    void Promise.resolve(it.return?.()).catch(() => {});
  }
}

/** Steady pace (item 64): every tick, exactly `perTick` pieces go out while the answer streams: data when there is
 *  some, padding records when there is not, so the relay sees neither token timing nor pauses (thinking versus
 *  writing). Review 96b: only whole SSE events are sent (never a piece cut mid-event, which would leave a tick without
 *  room for padding), at most `perTick` pieces per tick unless one event alone is larger; when the answer ends, its
 *  length-class padding starts in the same tick. Padding is budgeted: the first `maxPadBytes` at the full rate, then
 *  the pace drops once to `slowPerTick` (a visible step, like the step-ups) until `hardPadBytes`; only after that do
 *  ticks carry data alone. Clients that ask with x-r0-pace: 2 then get a cut record, so they do not claim the pace. */
export interface PaceOpts { /** U-speed2: Standard pace (see PACE_STANDARD) instead of Strict */ standard?: boolean; size?: number; tickMs?: number; perTick?: number; maxPerTick?: number; maxPadBytes?: number; slowPerTick?: number; hardPadBytes?: number; cutMarker?: boolean; stats?: ReframeStats & { ticks?: number; padBytes?: number; capped?: boolean; slowed?: boolean; rate?: number; steps?: number } }
/** The rate only ever doubles (16, 32, 64 pieces per tick), when more than 4 ticks of data wait, at most twice per
 *  phase: the relay can see a few rate steps per answer, instead of the timing of every token. */
export const PACE = { tickMs: 50, perTick: 16, maxPerTick: 64, maxPadBytes: 4 * 1024 * 1024, slowPerTick: 2, hardPadBytes: 16 * 1024 * 1024 };
/** U-speed2 (owner: "make it faster, never more than about 200 ms behind the model"): the Standard pace, the app's
 *  default. A tick every 25 ms with 8 pieces (the same padding rate as Strict). When more whole events wait than fit,
 *  all of them go out in the next tick, which is then padded up to a power of two of pieces (16, 32, 64, ...), so text
 *  is never more than one tick behind. When the answer ends, its length-class padding goes out at once instead of at
 *  the pace. What the relay can see beyond Strict: in which ticks the model wrote more than 4 KB (in power-of-two
 *  sizes), and when the answer ended. Strict (PACE) shows at most two rate steps per answer phase. */
export const PACE_STANDARD = { tickMs: 25, perTick: 8, slowPerTick: 1 };
const pow2At = (n: number, min: number) => { let k = min; while (k < n) k *= 2; return k; };

/** End positions of SSE event boundaries in `chunk`, given the stream's last bytes before it (same rule as endsAtEvent). */
export function boundariesIn(prev: Uint8Array, chunk: Uint8Array, base: number): number[] {
  const out: number[] = [];
  const at = (j: number) => (j >= 0 ? chunk[j] : prev[prev.length + j]); // j < 0 reaches into prev
  for (let j = 0; j < chunk.length; j++) {
    if (chunk[j] !== LF) continue;
    const a = at(j - 1), b = at(j - 2);
    if (a === LF || (a === CR && b === LF)) out.push(base + j + 1);
  }
  return out;
}

export async function* paced(src: AsyncIterable<Uint8Array>, o: PaceOpts = {}): AsyncGenerator<Uint8Array> {
  const std = !!o.standard;
  const size = o.size ?? PIECE, tickMs = o.tickMs ?? (std ? PACE_STANDARD.tickMs : PACE.tickMs), maxPad = o.maxPadBytes ?? PACE.maxPadBytes;
  const hardPad = Math.max(maxPad, o.hardPadBytes ?? PACE.hardPadBytes), slowPerTick = o.slowPerTick ?? (std ? PACE_STANDARD.slowPerTick : PACE.slowPerTick);
  let perTick = o.perTick ?? (std ? PACE_STANDARD.perTick : PACE.perTick), maxPerTick = Math.max(perTick, o.maxPerTick ?? PACE.maxPerTick), steps = 0;
  const st = Object.assign(o.stats ?? { pieces: 0, flushes: 0, padded: 0 }, { ticks: 0, padBytes: 0, capped: false, slowed: false, steps: 0 });
  const it = src[Symbol.asyncIterator]();
  const parts: Uint8Array[] = [];
  let held = 0, done = false, failed: unknown, stopped = false;
  let tail: Uint8Array = new Uint8Array(0); // last bytes received
  let rcv = 0, taken = 0; // bytes received and bytes taken, from the start of the stream
  const bounds: number[] = []; // event boundaries (end positions) not yet taken
  let atBound = true; // what was sent so far ends at an event boundary (the start is one)
  let sent = 0, classEnd = 0, cutSent = false;
  const pump = (async () => {
    try {
      for (;;) {
        if (stopped) return;
        const r = await it.next();
        if (r.done) return;
        if (!r.value?.length) continue;
        bounds.push(...boundariesIn(tail, r.value, rcv));
        parts.push(r.value); held += r.value.length; rcv += r.value.length;
        tail = tailOf(tail, r.value);
      }
    } catch (e) { failed = e; } finally { done = true; }
  })();
  const take = (n: number): Uint8Array => { // first n bytes of what is held
    const out = new Uint8Array(n);
    let k0 = 0;
    while (k0 < n) {
      const p = parts[0], k = Math.min(p.length, n - k0);
      out.set(p.subarray(0, k), k0); k0 += k;
      if (k === p.length) parts.shift(); else parts[0] = p.subarray(k);
    }
    held -= n; taken += n;
    let hit = false;
    while (bounds.length && bounds[0] <= taken) hit = bounds.shift() === taken;
    if (n > 0) atBound = hit;
    return out;
  };
  const pad = function* (n: number) { for (let i = 0; i < n; i++) { st.pieces++; sent += size; yield padRecord(size); } };
  try {
    for (;;) {
      await new Promise((r) => setTimeout(r, tickMs));
      const ended = done; // read once: the rest of this tick works on a stable view
      if (ended && failed) { const rest = held ? take(held) : undefined; if (rest) yield* flushPieces(rest, size, false); throw failed; }
      st.ticks++;
      if (!std && held > 4 * perTick * size && perTick < maxPerTick && steps < 2) { perTick = Math.min(maxPerTick, perTick * 2); steps++; st.steps!++; }
      st.rate = perTick;
      let slots = perTick;
      if (classEnd) { // the answer has ended: pad, still at the pace, up to its length class (item 65)
        const n = Math.min(slots, (classEnd - sent) / size);
        st.padBytes += n * size; yield* pad(n);
        if (sent >= classEnd) return;
        continue;
      }
      // Data: whole events that fit in this tick's slots (with room for the padding record that completes them).
      const room = slots * size;
      let end = 0;
      if (std) end = bounds.length ? bounds[bounds.length - 1] : 0; // Standard: every whole event that waits
      else for (const b of bounds) { if (b - taken + MIN_PAD <= room) end = b; else break; }
      if (!end && bounds.length) end = bounds[0]; // one event larger than a tick: data first
      if (end) {
        const p = flushPieces(take(end - taken), size, true, true);
        st.flushes++; st.padded++; st.pieces += p.length; slots -= p.length;
        for (const x of p) sent += x.length;
        yield* p;
        if (std && slots < 0) slots = pow2At(p.length, perTick) - p.length; // a bigger block, in a power-of-two size
      } else if (held >= 4 * maxPerTick * size || (ended && held)) {
        // Much data without any event boundary (not SSE-shaped), or the stream ended mid-event: send it as it is.
        const p = ended ? flushPieces(take(held), size, false) : [];
        if (!ended) for (; slots > 0 && held >= size; slots--) p.push(take(size));
        st.pieces += p.length; for (const x of p) sent += x.length;
        yield* p;
        if (ended) return;
        continue;
      }
      if (!atBound) continue; // mid-event (only after the fallback above): no padding can go in
      if (ended && !held) {
        // Length class, within the padding budget (review 65b); the class padding starts in this same tick.
        classEnd = answerClass(sent);
        if (sent >= classEnd || sent % size || st.padBytes + (classEnd - sent) > hardPad) return;
        const n = std ? (classEnd - sent) / size : Math.min(Math.max(slots, 0), (classEnd - sent) / size); // Standard: at once
        st.padBytes += n * size; yield* pad(n);
        if (sent >= classEnd) return;
        continue;
      }
      if (slots <= 0) continue;
      if (st.padBytes + slots * size > maxPad && !st.slowed) { // first budget used up: one step down to a slow pace
        st.slowed = true; perTick = slowPerTick; maxPerTick = Math.max(slowPerTick, maxPerTick); steps = 0;
        slots = Math.min(slots, perTick);
      }
      if (st.padBytes + slots * size > hardPad) {
        if (!st.capped) { st.capped = true; if (o.cutMarker && !cutSent) { cutSent = true; st.pieces++; sent += size; yield cutRecord(size); } }
        continue;
      }
      st.padBytes += slots * size; yield* pad(slots);
    }
  } finally {
    stopped = true;
    void Promise.resolve(it.return?.()).catch(() => {});
    void pump;
  }
}
