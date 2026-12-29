// REVIEW-B: the word lists Shielded uses to tell a name from another word. Loaded with import() when a Shielded model
// is used (about 444 KB gzipped since REVIEW-C added the Wikidata names, 130 KB before), never in the first load.
import { WORDS, FIRST_NAMES, LAST_NAMES, FIRST_TOP, LAST_TOP, FIRST_MORE, LAST_MORE, NAME_WORDS } from './shieldWords.data.ts';
import { KNOWN, CASUAL } from './shieldKnown.ts';

export interface ShieldWords {
  words: Set<string>; first: Set<string>; last: Set<string>; known: Set<string>;
  /** REVIEW-C: names that are also rarer English words ("bray"), and chat words that are never names ("lol", "teh") */
  nameWords: Set<string>; casual: Set<string>;
  /** REVIEW-C: the Wikidata first names and surnames that are not on the SSA and Census lists (all of them), and the
   *  common ones (given names of >= 20 people, family names of >= 50) */
  firstMore: Set<string>; lastMore: Set<string>; firstTop: Set<string>; lastTop: Set<string>;
}

const set = (s: string, sep: RegExp) => new Set(s.split(sep).map((w) => w.trim()).filter(Boolean));

export function build(): ShieldWords {
  return { words: set(WORDS, /\n/), first: set(FIRST_NAMES, /\n/), last: set(LAST_NAMES, /\n/), known: set(KNOWN, /\s+/), nameWords: set(NAME_WORDS, /\n/), casual: set(CASUAL, /\s+/), firstTop: set(FIRST_TOP, /\n/), lastTop: set(LAST_TOP, /\n/), firstMore: set(FIRST_TOP + '\n' + FIRST_MORE, /\n/), lastMore: set(LAST_TOP + '\n' + LAST_MORE, /\n/) };
}
