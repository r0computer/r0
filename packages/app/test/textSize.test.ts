import { describe, it, expect, beforeEach } from 'vitest';
import { applyTextSize, setTextSize, textSize } from '../src/lib/textSize.ts';

const store = new Map<string, string>();
class Sheet { css = ''; replaceSync(s: string) { this.css = s; } }
const doc = { adoptedStyleSheets: [] as Sheet[] };
beforeEach(() => {
  store.clear();
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  (globalThis as any).CSSStyleSheet = Sheet; (globalThis as any).document = doc;
});

describe('text size (U-textsize)', () => {
  it('standard needs no style sheet; a choice makes one, and only one', () => {
    applyTextSize();
    expect(doc.adoptedStyleSheets).toHaveLength(0);
    setTextSize('130'); setTextSize('115');
    expect(doc.adoptedStyleSheets).toHaveLength(1);
    expect(doc.adoptedStyleSheets[0].css).toBe('html { font-size: 115%; }');
    expect(textSize()).toBe('115');
    setTextSize('100');
    expect(doc.adoptedStyleSheets[0].css).toBe('');
    expect(store.size).toBe(0); // the default leaves nothing behind
  });
  it('a stored value that is not on the list is never used', () => {
    store.set('r0-textsize', '1%; } body { display: none');
    expect(textSize()).toBe('100');
  });
});
