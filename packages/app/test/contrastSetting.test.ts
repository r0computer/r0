import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { applyContrast, setContrast, contrast, STRONGER } from '../src/lib/contrast.ts';

const store = new Map<string, string>();
class Sheet { css = ''; replaceSync(s: string) { this.css = s; } }
const doc = { adoptedStyleSheets: [] as Sheet[] };
beforeEach(() => {
  store.clear();
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  (globalThis as any).CSSStyleSheet = Sheet; (globalThis as any).document = doc;
});

// relative luminance and contrast ratio (WCAG 2)
const lum = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const vars = (css: string) => Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2].toLowerCase()]));

describe('contrast (NIGHT-52a)', () => {
  it('standard needs no style sheet; Stronger makes one, and only one, for the screen', () => {
    applyContrast();
    expect(doc.adoptedStyleSheets).toHaveLength(0);
    setContrast('more'); setContrast('more');
    expect(doc.adoptedStyleSheets).toHaveLength(1);
    expect(doc.adoptedStyleSheets[0].css).toBe(`@media screen { :root { ${STRONGER} } }`);
    expect(contrast()).toBe('more');
    setContrast('auto');
    expect(doc.adoptedStyleSheets[0].css).toBe('');
    expect(store.size).toBe(0);
  });
  it('a stored value that is not on the list is never used', () => {
    store.set('r0-contrast', 'more } body { display: none');
    expect(contrast()).toBe('auto');
  });
  it('the setting and the device setting (tokens.css) use the same values', () => {
    const css = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
    const block = css.match(/@media \(prefers-contrast: more\) \{\s*:root \{([^}]*)\}/);
    expect(block).toBeTruthy();
    expect(vars(block![1])).toEqual(vars(STRONGER));
  });
  it('Stronger: borders at least 3:1 and grey text at least 9:1 on the page and on cards', () => {
    const css = readFileSync(new URL('../src/tokens.css', import.meta.url), 'utf8');
    const root = vars(css.match(/:root \{([\s\S]*?)\n\}/)![1]);
    const s = vars(STRONGER);
    // APP-look: also on the new surfaces (box, sheet, tiles)
    for (const ground of [root['--bg'], root['--surface'], root['--surface-2'], root['--box'], root['--sheet'], root['--tile'], root['--tile-2']]) {
      expect(ground).toMatch(/^#/);
      expect(ratio(s['--mut-s'], ground)).toBeGreaterThanOrEqual(9);
      expect(ratio(s['--edge'], ground)).toBeGreaterThanOrEqual(3);
      expect(ratio(s['--line'], ground)).toBeGreaterThanOrEqual(3);
      expect(ratio(s['--line-strong'], ground)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(s['--mut'], ground)).toBeGreaterThanOrEqual(9);
      expect(ratio(s['--code-com'], ground)).toBeGreaterThanOrEqual(7);
    }
  });
});
