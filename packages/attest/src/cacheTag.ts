// Item 147: the prompt-cache tag line, shared by the app (per chat) and the command line (per question). See
// app/src/lib/cacheSalt.ts for why.
export const saltLine = (tag: string) => `[chat tag ${tag}: random, not part of the conversation]`;
export const SALT_RE = /^\[chat tag ([0-9a-f]{24}): random, not part of the conversation\](?:\n\n)?/;

const TEMPLATE = saltLine('0'.repeat(24));
/** Could `s` still grow into the tag line? (The 24 tag characters may be any lowercase hex.) */
function couldBeTag(s: string): boolean {
  if (s.length > TEMPLATE.length) return false;
  for (let i = 0; i < s.length; i++) {
    const hex = i >= 10 && i < 34; // "[chat tag " is 10 characters
    if (hex ? !/[0-9a-f]/.test(s[i]) : s[i] !== TEMPLATE[i]) return false;
  }
  return true;
}
const ECHO_RE = /^\s*\[chat tag [0-9a-f]{24}: random, not part of the conversation\]\s*/;

/** SALT-echo: about once in 110 answers a model starts by repeating the tag line it was given. This takes it off the
 *  front of an answer as it streams: text that could still be the tag line is held back until it either is (dropped,
 *  with the blank lines after it) or is not (passed on whole). Only the start of an answer is ever touched. */
export class EchoedTagFilter {
  private held = '';
  private done = false;
  push(delta: string): string {
    if (this.done) return delta;
    this.held += delta;
    const m = ECHO_RE.exec(this.held);
    if (m) {
      // wait for what follows the tag line, so its blank lines go too
      if (m[0].length === this.held.length) return '';
      this.done = true; const rest = this.held.slice(m[0].length); this.held = ''; return rest;
    }
    if (couldBeTag(this.held.trimStart())) return '';
    this.done = true; const out = this.held; this.held = ''; return out;
  }
  /** The end of the answer: anything held back that was not the tag line. */
  end(): string {
    if (this.done) return '';
    this.done = true;
    const out = ECHO_RE.test(this.held) ? '' : this.held; this.held = '';
    return out;
  }
}
/** The same for a whole answer. */
export function withoutEchoedTag(text: string): string { const f = new EchoedTagFilter(); return f.push(text) + f.end(); }
