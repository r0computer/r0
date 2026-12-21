// Item 139: international host names in the link sheet. The URL parser gives the ASCII form (punycode, "xn--..."),
// which hides what a reader would see; the Unicode form can hide a lookalike ("аpple" with a Cyrillic "а"). The sheet
// shows both and warns about labels that mix scripts or are made only of letters that look Latin.

const BASE = 36, TMIN = 1, TMAX = 26, SKEW = 38, DAMP = 700, INITIAL_BIAS = 72, INITIAL_N = 128;
function adapt(delta: number, num: number, first: boolean): number {
  delta = first ? Math.floor(delta / DAMP) : delta >> 1;
  delta += Math.floor(delta / num);
  let k = 0;
  while (delta > ((BASE - TMIN) * TMAX) >> 1) { delta = Math.floor(delta / (BASE - TMIN)); k += BASE; }
  return k + Math.floor(((BASE - TMIN + 1) * delta) / (delta + SKEW));
}
const digit = (c: number) => (c >= 48 && c <= 57 ? c - 22 : c >= 65 && c <= 90 ? c - 65 : c >= 97 && c <= 122 ? c - 97 : BASE);

/** RFC 3492 decoding of one label without its "xn--" prefix; undefined when malformed. */
export function punyDecode(input: string): string | undefined {
  const out: number[] = [];
  const b = input.lastIndexOf('-');
  for (let j = 0; j < Math.max(0, b); j++) { const c = input.charCodeAt(j); if (c >= 0x80) return undefined; out.push(c); }
  let n = INITIAL_N, bias = INITIAL_BIAS, i = 0;
  for (let idx = b > 0 ? b + 1 : 0; idx < input.length;) {
    const oldi = i;
    for (let w = 1, k = BASE; ; k += BASE) {
      if (idx >= input.length) return undefined;
      const d = digit(input.charCodeAt(idx++));
      if (d >= BASE || d > Math.floor((0x7fffffff - i) / w)) return undefined;
      i += d * w;
      const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
      if (d < t) break;
      if (w > Math.floor(0x7fffffff / (BASE - t))) return undefined;
      w *= BASE - t;
    }
    const len = out.length + 1;
    bias = adapt(i - oldi, len, oldi === 0);
    if (Math.floor(i / len) > 0x10ffff - n) return undefined;
    n += Math.floor(i / len);
    i %= len;
    if (n > 0x10ffff || out.length > 255) return undefined;
    out.splice(i++, 0, n);
  }
  // review 140: a label that decodes to nothing or to plain ASCII is not a real international name (UTS 46 rejects it)
  if (!out.some((c) => c >= 0x80)) return undefined;
  try { return String.fromCodePoint(...out); } catch { return undefined; }
}

/** The host as a reader sees it (Unicode labels). */
export function hostToUnicode(host: string): string {
  return host.split('.').map((l) => (/^xn--/i.test(l) ? punyDecode(l.slice(4).toLowerCase()) ?? l : l)).join('.');
}

const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Armenian', 'Hebrew', 'Arabic', 'Han', 'Hiragana', 'Katakana', 'Hangul', 'Bopomofo', 'Thai', 'Georgian', 'Devanagari', 'Bengali', 'Cherokee', 'Lisu', 'Canadian_Aboriginal', 'Tifinagh', 'Vai'] as const;
type Script = (typeof SCRIPTS)[number] | 'Other';
const RE = Object.fromEntries(SCRIPTS.map((s) => [s, new RegExp(`\\p{Script=${s}}`, 'u')])) as Record<string, RegExp>;
/** Only ASCII digits and the hyphen are script-neutral (review 140: digits of other scripts count, "g০০gle"). */
function scriptOf(ch: string): Script | undefined {
  if (/[0-9\-_]/.test(ch)) return undefined;
  for (const s of SCRIPTS) if (RE[s].test(ch)) return s;
  if (/\p{Script=Common}|\p{Script=Inherited}/u.test(ch)) return undefined;
  return 'Other';
}
/** Script mixes that are normal (CJK writing systems also use Latin). */
const ALLOWED: Script[][] = [['Han', 'Hiragana', 'Katakana', 'Latin'], ['Han', 'Bopomofo', 'Latin'], ['Han', 'Hangul', 'Latin']];
/** CJK characters that look like Latin letters or digits; with Latin in the same label they warn. */
const CJK_LOOKALIKE = /[丨一〇丶ノ丿口ロㅇㅣㅡ이]/u;
/** Lowercase letters of other scripts that look like Latin ones upright (review 140: no letters that only look Latin
 *  as capitals or in italics, such as Cyrillic в к м н т г п). */
const LOOKALIKE: Partial<Record<Script, RegExp>> = {
  Cyrillic: /^[аеорсухіјѕԁһӏԛԝүɡ]+$/u,
  Greek: /^[οαρνιυ]+$/u,
  Armenian: /^[օսհոցգզ]+$/u,
};
/** Scripts whose letters are mostly Latin lookalikes: any label written in them warns. */
const ALWAYS_WARN: Script[] = ['Cherokee', 'Lisu', 'Canadian_Aboriginal', 'Tifinagh', 'Vai'];
/** A name in its own country's top-level domain is not a lookalike of a Latin name there (as browsers decide). */
const OWN_TLD: Partial<Record<Script, RegExp>> = {
  Cyrillic: /^(?:ru|su|by|bg|kz|kg|mk|mn|rs|tj|ua|uz|рф|срб|бел|укр|қаз|мкд|мон|бг)$/,
  Greek: /^(?:gr|cy|ελ|ευ)$/,
  Armenian: /^(?:am|հայ)$/,
};
/** Latin letters beyond ASCII that read as plain ones (dotless i, script g, small capitals, a dot or line below). */
const LATIN_TRICK = /[ıɡɑʏɩȷɪɴʀʟᴀᴄᴅᴇᴊᴋᴍᴏᴘᴛᴜᴠᴡᴢ]|[a-z][\u0323-\u0326\u0330\u0331]/u;

export interface HostView { ascii: string; unicode: string; idn: boolean; lookalike?: string }

export function viewHost(asciiHost: string): HostView {
  const unicode = hostToUnicode(asciiHost);
  const idn = unicode !== asciiHost;
  const labels = unicode.replace(/\.$/, '').split('.');
  const tld = labels[labels.length - 1] ?? '';
  let lookalike: string | undefined;
  for (const label of labels) {
    if (/^xn--/i.test(label)) { lookalike = `"${label}" is not a valid international name`; break; }
    const scripts = new Set<Script>();
    for (const ch of label) { const s = scriptOf(ch); if (s) scripts.add(s); }
    const list = [...scripts];
    const always = list.find((x) => ALWAYS_WARN.includes(x));
    if (always) { lookalike = `"${label}" uses ${always.replace('_', ' ')} letters, many of which look like Latin ones`; break; }
    if (scripts.size > 1) {
      const allowed = ALLOWED.some((a) => list.every((x) => a.includes(x)));
      if (!allowed) { lookalike = `"${label}" mixes ${list.join(' and ')} letters`; break; }
      if (scripts.has('Latin') && CJK_LOOKALIKE.test(label.normalize('NFC'))) { lookalike = `"${label}" mixes Latin letters with characters that look like them`; break; }
    }
    if (scripts.size === 1 && list[0] === 'Latin' && LATIN_TRICK.test(label.normalize('NFD'))) { lookalike = `"${label}" uses a letter that looks like a plain Latin one`; break; }
    const own = scripts.size === 1 ? OWN_TLD[list[0]] : undefined;
    const look = scripts.size === 1 ? LOOKALIKE[list[0]] : undefined;
    const letters = label.replace(/[0-9\-_]/g, '');
    if (look && letters && look.test(letters) && !(own && own.test(tld))) { lookalike = `"${label}" is written only in ${list[0]} letters that look like Latin ones`; break; }
  }
  return { ascii: asciiHost, unicode, idn, lookalike };
}
