// REVIEW-B: the word lists Shielded uses to tell a name from another capitalised word. Loaded with import() when a
// Shielded model is used (about 130 KB gzipped), never in the first load of the app.
import { WORDS, FIRST_NAMES, LAST_NAMES } from './shieldWords.data.ts';
import { KNOWN } from './shieldKnown.ts';

export interface ShieldWords { words: Set<string>; first: Set<string>; last: Set<string>; known: Set<string> }

const set = (s: string, sep: RegExp) => new Set(s.split(sep).map((w) => w.trim()).filter(Boolean));

export function build(): ShieldWords {
  return { words: set(WORDS, /\n/), first: set(FIRST_NAMES, /\n/), last: set(LAST_NAMES, /\n/), known: set(KNOWN, /\s+/) };
}
