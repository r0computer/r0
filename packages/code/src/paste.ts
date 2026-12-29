// NIGHT-53c: pasted text in a terminal. r0 code turns on the terminal's bracketed paste mode, so a paste arrives between
// ESC[200~ and ESC[201~. Its line breaks become ⏎ in the line being typed (nothing is sent until the user presses Enter,
// and they see the whole paste first), and control characters inside it are dropped: a pasted Ctrl+C, Ctrl+D or Ctrl+Z
// byte used to act as that key. Before, a paste without a final line break (the usual copy from an editor) sent every
// line but the last at once and left the last one behind as the start of the next message.
import { Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

/** Stands for a pasted line break in the line being typed; turned back into \n when the line is sent. */
export const PASTE_NL = '\u23ce';
export const PASTE_ON = '\x1b[?2004h', PASTE_OFF = '\x1b[?2004l';
const START = '\x1b[200~', END = '\x1b[201~';

type TtyIn = NodeJS.ReadableStream & { isTTY?: boolean; isRaw?: boolean; setRawMode?: (m: boolean) => unknown };

/** Sits between the terminal and readline; looks like the terminal to readline (isTTY, setRawMode). */
export class PasteInput extends Transform {
  /** Pasted line breaks in the line being typed, not yet sent. */
  pasted = 0;
  /** Called when Ctrl+Z is typed (outside a paste), before readline stops the program. */
  onSuspend?: () => void;
  private pasting = false;
  private rest = '';
  private timer: NodeJS.Timeout | undefined;
  private dec = new StringDecoder('utf8');
  constructor(readonly src: TtyIn) { super(); }
  get isTTY() { return !!this.src.isTTY; }
  get isRaw() { return !!this.src.isRaw; }
  setRawMode(m: boolean) { this.src.setRawMode?.(m); return this; }

  _transform(chunk: Buffer | string, _enc: BufferEncoding, done: () => void) {
    clearTimeout(this.timer); this.timer = undefined;
    this.feed(this.rest + (typeof chunk === 'string' ? chunk : this.dec.write(chunk)));
    // a marker cut between two reads: wait a moment for the rest (a lone Esc goes on after 30 ms)
    if (this.rest) this.timer = setTimeout(() => { const r = this.rest; this.rest = ''; this.emitText(r); }, 30);
    done();
  }
  _flush(done: () => void) { clearTimeout(this.timer); const r = this.rest + this.dec.end(); this.rest = ''; if (r) this.emitText(r); done(); }

  private feed(s: string) {
    this.rest = '';
    for (;;) {
      const mark = this.pasting ? END : START, i = s.indexOf(mark);
      if (i < 0) {
        // keep a tail that may be the start of a marker
        let keep = 0;
        for (let k = Math.min(mark.length - 1, s.length); k > 0; k--) if (mark.startsWith(s.slice(-k))) { keep = k; break; }
        this.emitText(s.slice(0, s.length - keep)); this.rest = s.slice(s.length - keep);
        return;
      }
      this.emitText(s.slice(0, i)); this.pasting = !this.pasting; s = s.slice(i + mark.length);
    }
  }
  private emitText(s: string) {
    if (!s) return;
    if (this.pasting) {
      s = s.replace(/\r\n|\r|\n/g, () => { this.pasted++; return PASTE_NL; })
        // every other control character (Esc, Ctrl+C/D/Z, backspace, ...) would act as a key; a tab stays
        .replace(/[\x00-\x08\x0b-\x1f\x7f\x80-\x9f]/g, '');
    } else if (s.includes('\x1a')) this.onSuspend?.();
    if (s) this.push(Buffer.from(s, 'utf8'));
  }
}

/** A line as readline gave it -> the text the user meant (pasted line breaks back) and how many lines it has. */
export function unpaste(line: string, pi?: PasteInput): { text: string; lines: number } {
  if (!pi?.pasted || !line.includes(PASTE_NL)) { if (pi) pi.pasted = 0; return { text: line, lines: 1 }; }
  pi.pasted = 0;
  const text = line.split(PASTE_NL).join('\n');
  return { text, lines: text.replace(/\n+$/, '').split('\n').length };
}
