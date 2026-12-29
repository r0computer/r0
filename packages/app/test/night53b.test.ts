// NIGHT-53b: on a phone keyboard, Return/Go/Done in a one-line field must do what the field's button does (or move to
// the next field), as a form's submit does. Fields outside a <form> need their own Enter handler. Words still being
// written in an input method never reach these handlers (installImeGuard, U-ime).
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../src/ui/', import.meta.url);
/** End of a JSX tag starting at i, skipping {...} expressions and strings inside them. */
function tagEnd(s: string, i: number): number {
  let d = 0; let q = '';
  for (; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = ''; } else if (d > 0 && (c === '"' || c === "'" || c === '`')) q = c;
    else if (c === '{') d++; else if (c === '}') d--; else if (c === '>' && d === 0) return i;
  }
  return i;
}
/** One-line text fields that are not inside a <form> and have no Enter handler. */
function loose(): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.tsx'))) {
    const s = readFileSync(new URL(f, dir), 'utf8'); let depth = 0;
    for (const m of s.matchAll(/<form\b|<\/form>|<input\b/g)) {
      if (m[0] === '<form') { depth++; continue; }
      if (m[0] === '</form>') { depth--; continue; }
      const tag = s.slice(m.index!, tagEnd(s, m.index! + m[0].length));
      if (/type="(checkbox|radio|file|range|color|hidden)"/.test(tag) || /\breadOnly\b(?!=\{busy)/.test(tag)) continue;
      if (depth > 0 || /onKeyDown|\{\.\.\.ret\}/.test(tag)) continue;
      out.push(`${f}:${(tag.match(/id=\{?[`"]?([^"`} ]+)/) ?? [])[1] ?? '?'}`);
    }
  }
  return out.sort();
}

describe('NIGHT-53b: Return on a phone keyboard', () => {
  it('every one-line field takes Return, except the ones with a reason', () => {
    // Connect: moving credits to an assistant is confirmed with its own button on purpose. LaunchPlan Text: saved on
    // change (Return commits it). lc-token: no single action follows it (a signature step appears below).
    expect(loose()).toEqual(['Connect.tsx:cn', 'LaunchPlan.tsx:lc-${k', 'LaunchPlan.tsx:lc-token']);
  });
  it('the wallet fields added here name the key and run the button action', () => {
    const read = (f: string) => readFileSync(new URL(f, dir), 'utf8');
    const line = (src: string, id: string) => src.split('\n').find((l) => l.includes(`id="${id}"`)) ?? '';
    expect(line(read('Swap.tsx'), 'trade-cap')).toMatch(/enterkeyhint="done".*e\.key === 'Enter'.*save\(\)/);
    expect(line(read('LaunchCard.tsx'), 'lc-other')).toMatch(/enterkeyhint="go".*e\.key === 'Enter'.*run\(\)/);
    expect(line(read('Track.tsx'), 'track-new')).toMatch(/enterkeyhint="go".*e\.key === 'Enter'.*prove\(\)/);
    expect(line(read('Personas.tsx'), 'pn')).toMatch(/enterkeyhint="next".*focus\(\)/);
    const lp = read('LaunchPlan.tsx');
    expect(lp).toMatch(/const ret = \{ enterkeyhint: 'done' as const, onKeyDown: .*doSave\(\)/);
    expect(lp).toMatch(/\{\.\.\.ret\} autocapitalize="characters" spellcheck=\{false\}/); // the ticker: capitals, no spelling
  });
});
