// U-rtl: text direction for Arabic, Hebrew, Persian, Urdu, Syriac, Thaana, N'Ko and other right-to-left scripts.
// The app is left-to-right; each block of an answer takes the direction of its first strong letter (Unicode bidi
// rule P2), so an Arabic answer reads from the right, an English one from the left, and a mixed one by paragraph.
// Code and formulas are skipped: they are always shown left-to-right.
import type { Block, Inline } from './markdown.ts';

export type Dir = 'rtl' | 'ltr';

// Right-to-left letters: Hebrew to N'Ko/Samaritan/Mandaic/Arabic Extended (0590-08FF), Hebrew and Arabic
// presentation forms, and the supplementary RTL blocks (Phoenician .. Adlam, Arabic mathematical letters).
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
// Strong letters of any script (marks and digits are weak or neutral and do not decide).
const STRONG = /[\p{L}\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/gu;

/** Direction of the first strong letter, or undefined when there is none (digits, punctuation, emoji only). */
export function dirOf(s: string): Dir | undefined {
  STRONG.lastIndex = 0;
  const m = STRONG.exec(s);
  return m ? (RTL.test(m[0]) ? 'rtl' : 'ltr') : undefined;
}

function inl(n: Inline[]): Dir | undefined {
  for (const x of n) {
    const d = x.t === 'text' ? dirOf(x.v) : 'c' in x ? inl(x.c) : undefined; // code, math, br: skipped
    if (d) return d;
  }
  return undefined;
}

/** Direction of a markdown block (first strong letter of its text, in reading order). */
export function blockDir(b: Block): Dir | undefined {
  switch (b.t) {
    case 'p': case 'h': return inl(b.c);
    case 'quote': return blocksDir(b.c);
    case 'list': for (const it of b.items) { const d = blocksDir(it); if (d) return d; } return undefined;
    case 'table': for (const c of b.head) { const d = inl(c); if (d) return d; } for (const r of b.rows) for (const c of r) { const d = c && inl(c); if (d) return d; } return undefined;
    default: return undefined; // code, math, hr
  }
}

export function blocksDir(bs: Block[]): Dir | undefined {
  for (const b of bs) { const d = blockDir(b); if (d) return d; }
  return undefined;
}

/** Inline direction, exported for table cells and headings. */
export const inlineDir = inl;
