// r0 code: NIGHT-50c. Characters that print as nothing (zero-width space, soft hyphen, word joiner, byte order mark,
// tag characters, variation selectors, line and paragraph separators, filler letters) are shown as visible codes, so a
// diff or a command the user is asked to allow shows every character that will be written or run. Otherwise "admin"
// and "adm\u200bin" look the same in the diff, and tag characters can carry a whole hidden sentence.
//
// Scripts that need some of them keep them where they belong: the zero-width (non-)joiner between letters of a
// non-Latin script (Persian, Arabic, Indic) or inside an emoji sequence, a variation selector after a non-ASCII
// character (emoji presentation, a Han ideograph variant, a Mongolian letter) or before the keycap mark, and the tag
// run of a subdivision flag. Between ASCII letters, at the start or end, or in a run, they are always shown.

const RE = /\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}|[\u00ad\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200d\u2028\u2029\u2060-\u2064\u206a-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
/** In a command, spaces that are not the plain space are shown too: the shell does not split words at them. */
const SPACES = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/gu;

const ONE = new RegExp(RE.source.split('|')[1], 'u');
const isInvisible = (cp: number | undefined) => cp !== undefined && ONE.test(String.fromCodePoint(cp));
const letterish = (cp: number | undefined) => cp !== undefined && cp > 0x7f && !isInvisible(cp) && /[\p{L}\p{M}\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}]/u.test(String.fromCodePoint(cp));

const code = (cp: number) => (cp < 0x100 ? `\\x${cp.toString(16).padStart(2, '0')}` : cp < 0x10000 ? `\\u${cp.toString(16).padStart(4, '0')}` : `\\u{${cp.toString(16)}}`);

function prevCp(s: string, at: number): number | undefined {
  if (at <= 0) return undefined;
  const lo = s.charCodeAt(at - 1);
  return lo >= 0xdc00 && lo <= 0xdfff && at >= 2 ? s.codePointAt(at - 2) : lo;
}

/** Keeps a joiner or selector where a script or an emoji needs it. */
function needed(cp: number, prev: number | undefined, next: number | undefined): boolean {
  if (cp === 0x200c || cp === 0x200d) return (letterish(prev) || (cp === 0x200d && prev === 0xfe0f)) && letterish(next);
  if (cp >= 0xfe00 && cp <= 0xfe0f) return next === 0x20e3 ? prev !== undefined && /[0-9#*]/.test(String.fromCodePoint(prev)) : prev !== undefined && prev > 0x7f && !isInvisible(prev);
  if (cp >= 0x180b && cp <= 0x180f) return prev !== undefined && /\p{Script=Mongolian}/u.test(String.fromCodePoint(prev));
  if (cp >= 0xe0100 && cp <= 0xe01ef) return prev !== undefined && /\p{Script=Han}/u.test(String.fromCodePoint(prev));
  return false;
}

/** `s` with every character that prints as nothing shown as a code (\u200b), except where a script needs it; in a
 *  command (`exact`) also every space that is not the plain space. */
export function visible(s: string, exact = false): string {
  const t = s.replace(RE, (c: string, at: number, all: string) => {
    if (c.length > 2) return c; // a subdivision flag
    const cp = c.codePointAt(0)!;
    return needed(cp, prevCp(all, at), all.codePointAt(at + c.length)) ? c : code(cp);
  });
  return exact ? t.replace(SPACES, (c) => code(c.codePointAt(0)!)) : t;
}

/** Text from a model, a file, a command or another person, made safe to print in a terminal: control characters
 *  (which could move the cursor, clear a line or recolour it) and direction-changing marks are shown as codes, and so
 *  is every character that prints as nothing (see visible). Newlines and tabs stay; Windows line ends read as line
 *  ends, except in a command (`exact`), where every \r is shown. */
export function printable(s: string, exact = false): string {
  return visible((exact ? String(s) : String(s).replace(/\r\n/g, '\n')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (c) => code(c.charCodeAt(0))), exact);
}
