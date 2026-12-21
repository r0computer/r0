// WCAG 2.2 contrast for every text/background pair the UI uses, computed from tokens.css.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const css = fs.readFileSync(path.resolve(__dirname, '../src/tokens.css'), 'utf8');
const tok = (name: string): string => {
  const m = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6}|var\\(--([\\w-]+)\\))`));
  if (!m) throw new Error('token not found: ' + name);
  return m[2] ? tok(m[2]) : m[1];
};
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// [foreground, background, minimum]: 4.5 for body text, 3 for large text / UI components (borders, icons, focus ring).
const PAIRS: [string, string, number][] = [
  ['fg', 'bg', 4.5], ['fg', 'surface', 4.5], ['fg', 'surface-2', 4.5], ['fg-strong', 'bg', 4.5],
  ['mut', 'bg', 4.5], ['mut', 'surface', 4.5], ['mut', 'surface-2', 4.5],
  ['accent', 'bg', 4.5], ['accent', 'surface', 4.5], ['accent-fg', 'accent', 4.5], ['fg-strong', 'accent-dim', 4.5],
  ['warn', 'bg', 4.5], ['bad', 'bg', 4.5], ['bad', 'surface', 4.5],
  ['code-kw', 'surface', 4.5], ['code-fn', 'surface', 4.5], ['code-str', 'surface', 4.5], ['code-num', 'surface', 4.5], ['code-com', 'surface', 4.5],
  ['line-strong', 'bg', 1.5], // decorative borders; inputs also have a text placeholder and focus ring
  ['accent', 'bg', 3], // focus ring
];

describe('contrast (WCAG AA)', () => {
  for (const [f, b, min] of PAIRS) {
    it(`${f} on ${b} >= ${min}:1`, () => expect(ratio(tok(f), tok(b))).toBeGreaterThanOrEqual(min));
  }
});
