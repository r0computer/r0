// Padding records the r0 gateway may add to a streamed SSE answer (item 59): ": r0-pad" + spaces + "\n\n", always
// at an event boundary, and only when the client asked for it (request header x-r0-pad: 1). The client removes them
// before hashing, so the hash still covers exactly the bytes the enclave sent (and signed).
import { concat, enc } from './bytes.ts';

export const PAD_HEADER = 'x-r0-pad';
/** Asks for the steady pace (item 64); needs PAD_HEADER too. The answer says x-r0-paced: 1 when it was paced. */
export const PACE_HEADER = 'x-r0-pace';
/** U-speed2: which pace the client asked for, inside the sealed request: 'standard' (fast, the app's default). Absent: Strict. */
export const PACE_MODE_HEADER = 'x-r0-pace-mode';
export const PAD_MARK = enc.encode(': r0-pad');
const LF = 0x0a, CR = 0x0d, SP = 0x20;

/** A padding record of exactly `n` bytes (n >= PAD_MARK.length + 2). */
export function padRecord(n: number): Uint8Array {
  const b = new Uint8Array(n).fill(SP);
  b.set(PAD_MARK, 0); b[n - 2] = LF; b[n - 1] = LF;
  return b;
}

/** Review 96b: the record the gateway sends (only to clients that asked with x-r0-pace: 2) when an answer's pace
 *  padding ran out: ": r0-pad!" + spaces + LF LF. The client then does not claim the steady pace. */
export function cutRecord(n: number): Uint8Array { const b = padRecord(n); b[PAD_MARK.length] = BANG; return b; }
const BANG = 0x21;
/** Longest run of padding-like bytes held back before they count as content (review 96c: bounded memory). */
const MAX_HELD = 4096;

/** Streaming remover of padding records. Bytes that are not a complete padding record at an event boundary pass. */
export class PadStripper {
  private bound = true; // at the start of a record
  private lineEmpty = true; // nothing but CR since the last LF
  private held: Uint8Array = new Uint8Array(0);
  /** A cut record was seen: the steady pace stopped before the end of this answer. */
  cut = false;

  push(chunk: Uint8Array): Uint8Array {
    const d = this.held.length ? concat(this.held, chunk) : chunk;
    this.held = new Uint8Array(0);
    const out: number[] = [];
    let i = 0;
    while (i < d.length) {
      if (this.bound) {
        const pad = this.padAt(d, i);
        if (pad === 'more' && d.length - i <= MAX_HELD) { this.held = d.slice(i); break; }
        if (pad === 'more') { this.bound = false; continue; } // too long for a padding record: content after all
        if (pad > 0) { i = pad; continue; } // skip the whole record; still at a boundary
        this.bound = false;
      }
      const b = d[i++];
      out.push(b);
      // Same rule as the gateway (reframe.ts endsAtEvent): an LF ending an empty line ends an event, with LF or
      // CRLF line ends (item 63), also in runs of 3+ line ends.
      if (b === LF) { if (this.lineEmpty) this.bound = true; this.lineEmpty = true; }
      else if (b !== CR) this.lineEmpty = false;
    }
    return Uint8Array.from(out);
  }

  /** Bytes held back at the end (an unfinished record that looked like padding): they are content after all. */
  end(): Uint8Array { const h = this.held; this.held = new Uint8Array(0); return h; }

  /** End index of a padding record starting at i, 0 if none, 'more' if the data ends before it can tell. */
  private padAt(d: Uint8Array, i: number): number | 'more' {
    for (let k = 0; k < PAD_MARK.length; k++) {
      if (i + k >= d.length) return 'more';
      if (d[i + k] !== PAD_MARK[k]) return 0;
    }
    let k = i + PAD_MARK.length;
    if (k >= d.length) return 'more';
    const cut = d[k] === BANG;
    if (cut) k++;
    while (k < d.length && d[k] === SP) k++;
    if (k + 1 >= d.length) return 'more';
    if (d[k] === LF && d[k + 1] === LF) { if (cut) this.cut = true; return k + 2; }
    return 0;
  }
}

/** Answer length classes (item 65): the smallest of 2^k and 3 * 2^(k-1) bytes that holds n, at least 4 KiB. A padded
 *  answer ends at its class, so the relay learns its length only to within a factor of 1.5. */
export function answerClass(n: number): number {
  let c = 4096;
  for (;;) { if (c >= n) return c; if (c * 1.5 >= n) return c * 1.5; c *= 2; }
}
